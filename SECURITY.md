# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.26.x | Yes |
| 1.25.x and older | No |

## Reporting a vulnerability

Report it privately through GitHub's
[private vulnerability reporting](https://github.com/aa-blinov/monos/security/advisories/new),
or to the address in the repository owner's profile.

Please include:

- what the problem is, and which file or command is involved,
- how to reproduce it,
- the impact you expect.

You should get an acknowledgement within a few days. If the report is valid,
a fix and a release follow; if it is not, you will be told why.

## Known dependency advisories

Checked on 2026-12-09 with `npm audit --omit=dev`. The backend has no findings. The frontend reports one vulnerable package, `svelte@4.2.20`, grouping six moderate advisories whose fixed releases are in Svelte 5:

- Five advisories are specific to server-side rendering: `GHSA-crpf-4hrx-3jrp`, `GHSA-m56q-vw4c-c2cp`, `GHSA-f7gr-6p89-r883`, `GHSA-phwv-c562-gvmh` and `GHSA-pr6f-5x2q-rwfp`. Monos is a client-only SPA and does not run Svelte SSR or hydration, so those code paths are not shipped.
- `GHSA-rcqx-6q8c-2c42` concerns DOM clobbering and requires user-controlled attribute spreading on both a form and an input or button inside it. Monos does not render note HTML as trusted form markup, and its forms do not use that spreading pattern. No exploit path is known in the current application.

The remaining finding is recorded rather than hidden by lowering the audit level. Removing it requires a Svelte 5 migration; until then, keep untrusted note HTML sanitized and do not spread user-controlled attributes onto forms or their controls.

## What counts as a vulnerability

The security surface of this project is:

- **the network interface, and the files it reads**
- **the dependency tree**

A bug that makes the project misbehave in a way a user can trigger is a bug,
and is welcome as an issue. A bug that lets someone who should not have
access reach data they should not see is a vulnerability, and should be
reported privately.

## What is not a vulnerability

- A missing hardening that has no exploit path.
- A finding that depends on an already-compromised machine.
- A denial of service against your own instance.
