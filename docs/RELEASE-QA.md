# Before a release: QA

Run these in order on the commit that will be released. Everything passes, or the release waits. The release itself
(version bump, tag, publishing) is a separate step and only after this list is green.

| # | Check | Command | What it proves |
|---|-------|---------|----------------|
| 1 | Static checks | `npm run check:shared`, `npm run check:cloud`, `npm run check:frontend` | The server parses; Svelte and its a11y checks have no errors |
| 2 | Shared and Electron tests | `npm run test:shared` and `npm run test:electron` | File names, links, recurrence; the menu, the window, links and the preload contract |
| 3 | API and worker | `npm run test:cloud` with `TEST_DATABASE_URL`, `TEST_REDIS_URL`, `TEST_S3_ENDPOINT` | Accounts, notes, sharing, MCP, two replicas, OCR. Without the variables the PostgreSQL, Redis and S3 tests are skipped |
| 4 | Frontend tests | `npm run test:frontend` | Pure logic, components, the guards for contrast, motion and icon scale |
| 5 | Docs and release notes | `npm run test:docs` and `npm run test:release` | Every module and route is documented, and the release reads the exact changelog entry |
| 6 | Build and end to end | `npm run build:cloud` and `npm run test:e2e:cloud` | The production build, and the browser journeys: sign-in, notes, conflicts, sharing, security, motion, phone widths |
| 7 | CI | the `ci` and `house style` workflows on the commit | The same checks on a clean machine, with real PostgreSQL, Redis and S3 |

## Release automation

Branch pushes run `ci.yml`; they do not build desktop installers. A `v*` tag runs only `desktop-build.yml`, which runs the checks, builds all three platforms, extracts that version's entry from `CHANGELOG.md` with `scripts/release-notes.mjs`, and publishes the release. A missing or empty changelog entry fails the release before assets are uploaded.

`release.yml` is manual recovery only: it attaches artefacts from an already successful Desktop Builds run to an existing tag. It never rebuilds and never creates a second release on a branch push.

Versions are dates, not semver. The site and the landing page name themselves after the commit they were built from,
`2027.1.2 (af2cf2f)`, and nobody bumps anything. A desktop release takes the day: the same `2027.1.2` in `package.json`,
`package-lock.json`, the `CHANGELOG.md` heading and the `v2027.1.2` tag, one release a day at most.

Android has its own releases and takes the version from the commit too (`2027.1.2.342`, the day and the UTC time): commit,
then run `scripts/release-android.sh --publish`. The script refuses an APK signed with another key. Installed apps find the
release on their own, and it never becomes the repository's latest release.

The server needs no release: a push to `master` deploys it, and open pages move to it on their own. After that, open the site and check `/api/cloud/ready`.

## Not covered by a script

Check these by hand on the devices that matter:

- the desktop installers on Windows, macOS and Linux, and installing over the previous version;
- the Android update from inside the app, the widget and the share sheet;
- a note written without a connection that arrives after it returns;
- an outside AI app that connects to `/mcp`, see the checks in [MCP.md](MCP.md).
