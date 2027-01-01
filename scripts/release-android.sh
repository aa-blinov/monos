#!/usr/bin/env bash
# Builds the signed APK; with --publish also puts it on GitHub, where installed apps find it.
# Android releases have their own tags and never become "latest": that one belongs to the desktop.
set -euo pipefail
cd "$(dirname "$0")/.."

set -a
. "${MONOS_KEYSTORE_ENV:-$HOME/.local/monos-android-keystore.env}"
set +a

(cd webui/frontend && npm run build:cloud)
(cd android && ./gradlew testReleaseUnitTest assembleRelease)

version=$(sed -n 's/.*versionName = "\(.*\)"/\1/p' android/app/build.gradle.kts)
apk="android/app/build/outputs/apk/release/monos-android-v$version.apk"
cp android/app/build/outputs/apk/release/app-release.apk "$apk"

# Gradle falls back to the debug key without a word, and a phone refuses an update signed by another key.
expected=d980967b8d86b9b139e3b0227affb3b4fcfa8e269e568ed1662b643115f12ea5
apksigner=$(find "$ANDROID_HOME/build-tools" -name apksigner | sort -V | tail -1)
"$apksigner" verify --print-certs "$apk" | grep -q "$expected" || { echo "$apk is not signed with the release key" >&2; exit 1; }
echo "$apk"

if [ "${1:-}" = "--publish" ]; then
  gh release create "android-v$version" "$apk" --target "$(git rev-parse HEAD)" --latest=false \
    --title "Monos Android v$version" --notes "${2:-Android app $version}"
fi
