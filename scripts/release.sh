#!/usr/bin/env bash
# One release, every surface: the server and the site (a push to master deploys both), the desktop installers (the tag
# builds them in CI) and the signed APK, built here because the signing key never leaves this machine.
# Every step that is already done is skipped, so after a failure run it again.
set -euo pipefail
cd "$(dirname "$0")/.."

die() { echo "$*" >&2; exit 1; }

[ "$(git branch --show-current)" = master ] || die "Release from master"
[ -z "$(git status --porcelain)" ] || die "Commit or drop the changes first"
git fetch --quiet --tags origin master
git merge-base --is-ancestor origin/master HEAD || die "Pull first: origin/master is ahead"

# A rerun after midnight still finishes the release it began.
if [[ "$(git log -1 --format=%s)" =~ ^release:\ ([0-9.]+)$ ]]; then
  version="${BASH_REMATCH[1]}"
else
  version=$(TZ=UTC date +%Y.%-m.%-d)
  git rev-parse -q --verify "refs/tags/v$version" >/dev/null && die "v$version is already out: one release a day, the next one is tomorrow"
  sed -i "0,/^## Unreleased\$/s//## $version — $(TZ=UTC date +%F)/" CHANGELOG.md
  node scripts/release-notes.mjs CHANGELOG.md "v$version" >/dev/null || { git checkout CHANGELOG.md; die "Nothing under ## Unreleased"; }
  npm version "$version" --no-git-tag-version --allow-same-version >/dev/null
  git commit -qam "release: $version"
fi
sha=$(git rev-parse HEAD)
notes=$(node scripts/release-notes.mjs CHANGELOG.md "v$version")

# watch <workflow file> <branch or tag>: waits for the run of this commit and fails with it.
watch() {
  local id=""
  for _ in $(seq 30); do
    id=$(gh run list --workflow "$1" --branch "$2" --commit "$sha" --limit 1 --json databaseId -q '.[0].databaseId')
    [ -n "$id" ] && break
    sleep 5
  done
  [ -n "$id" ] || die "$1 did not start for $sha"
  echo "$1: run $id"
  gh run watch "$id" --exit-status --interval 20 >/dev/null || die "$1 failed: gh run view $id --log-failed"
}

git push origin master
for workflow in ci.yml house-style.yml pages.yml; do watch "$workflow" master; done

if ! git rev-parse -q --verify "refs/tags/v$version" >/dev/null; then git tag "v$version"; fi
git push origin "v$version"

android="android-v$(TZ=UTC git log -1 --date=format-local:%Y.%-m.%-d.%-H%M --format=%cd)"
gh release view "$android" >/dev/null 2>&1 || scripts/release-android.sh --publish "$notes"

watch desktop-build.yml "v$version"

# Done means a person can get it, not that a workflow was green.
assets=$(gh release view "v$version" --json assets -q '.assets[].name')
for kind in '\.exe$' 'arm64\.dmg$' "$version\.dmg\$" '\.AppImage$' '\.deb$'; do
  grep -q "$kind" <<<"$assets" || die "v$version has no $kind"
done
gh release view "$android" --json assets -q '.assets[].name' | grep -q '\.apk$' || die "$android has no APK"
for _ in $(seq 60); do
  live=$(curl -fsS https://monos.blinov.monster/version.json || true)
  [[ "$live" == *"(${sha:0:7})"* ]] && { echo "Released $version: server, site, desktop, $android"; exit 0; }
  sleep 15
done
die "The server still answers $live, expected ${sha:0:7}"
