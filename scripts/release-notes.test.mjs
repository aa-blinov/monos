import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { extractReleaseNotes } from './release-notes.mjs';

const changelog = `# Changelog

## Unreleased

### Added

- Not published yet.

## [1.26.1] - 2026-12-09

### Fixed

- MCP search honours note bodies.

## 1.26.0 — 2026-12-08

### Changed

- Previous release.
`;

test('release notes come from the exact changelog version, without the version heading', () => {
  assert.equal(extractReleaseNotes(changelog, 'v1.26.1'), '### Fixed\n\n- MCP search honours note bodies.\n');
  assert.equal(extractReleaseNotes(changelog, '1.26.0'), '### Changed\n\n- Previous release.\n');
});

test('release notes never confuse a version prefix with another release', () => {
  assert.throws(() => extractReleaseNotes(changelog, 'v1.2'), /no entry for 1\.2/);
  assert.throws(() => extractReleaseNotes(changelog, 'v9.9.9'), /no entry for 9\.9\.9/);
});

test('a release tag and a non-empty entry are required', () => {
  assert.throws(() => extractReleaseNotes(changelog, ''), /release tag is required/);
  assert.throws(() => extractReleaseNotes('## 1.0.0 — 2026-01-01\n\n## 0.9.0 — 2025-01-01\n\n- Old.\n', 'v1.0.0'), /entry for 1\.0\.0 is empty/);
});

test('branch pushes run CI once and version tags are built and published only by Desktop Builds', () => {
  const ci = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const desktop = fs.readFileSync(new URL('../.github/workflows/desktop-build.yml', import.meta.url), 'utf8');
  const recovery = fs.readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(ci, /push:\s*\n\s*branches:\s*\n\s*- '\*\*'/);
  assert.doesNotMatch(ci, /tags:/);
  assert.match(desktop, /push:\s*\n\s*tags:\s*\n\s*- 'v\*'/);
  assert.doesNotMatch(desktop, /branches:/);
  assert.match(desktop, /node scripts\/release-notes\.mjs CHANGELOG\.md "\$RELEASE_TAG"/);
  assert.match(desktop, /release:[\s\S]*?steps:\s*\n\s*- uses: actions\/checkout@(?:v7|[0-9a-f]{40} # v7)[\s\S]*?Prepare release notes/);
  assert.match(desktop, /body_path: release-notes\.md/);
  assert.doesNotMatch(desktop, /generate_release_notes:/);
  assert.doesNotMatch(recovery, /push:/);
  assert.match(recovery, /workflow_dispatch:/);
});

test('the one release command ships every surface', () => {
  const script = fs.readFileSync(new URL('./release.sh', import.meta.url), 'utf8');
  for (const step of ['git push origin master', 'pages.yml', 'ci.yml', 'house-style.yml', 'desktop-build.yml', 'release-android.sh --publish', 'version.json']) {
    assert.ok(script.includes(step), `release.sh lost the step ${step}`);
  }
});
