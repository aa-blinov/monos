# Documentation

The documents for Monos, a cloud-first notes workspace: one server, and a
browser, an Android app and a desktop client that open it.

| Document | What it covers |
| --- | --- |
| [architecture.md](architecture.md) | The system architecture: the Cloud layers first, then the theme system, the frontend modules and the history of the retired Local version. |
| [API.md](API.md) | Every route registered in `cloud/api/src/`. |
| [CLOUD-API.md](CLOUD-API.md) | The Cloud identity and personal vault API contract. |
| [CLOUD-DEPLOY.md](CLOUD-DEPLOY.md) | Self-hosting Monos Cloud in production with Docker Compose, PostgreSQL, Redis, S3 storage, mail, backups and TLS. |
| [../cloud/api/README.md](../cloud/api/README.md) | The Cloud API production runtime, development stand, environment and boundaries. |
| [STATE.md](STATE.md) | Where the state lives, who owns it and how it flows. |
| [LIB.md](LIB.md) | Every pure helper in the frontend, grouped by what it does. |
| [FRONTMATTER.md](FRONTMATTER.md) | The metadata a note may carry at the top of its text. |
| [CONTRIBUTING.md](CONTRIBUTING.md) | The workflow and the conventions of a change. |
| [PUBLISHING.md](PUBLISHING.md) | How to make the repository public without leaking the notes. |
| [MCP.md](MCP.md) | Connecting AI apps to the Cloud: sign-in, tokens and scopes, tools, security and troubleshooting. |
| [RELEASE-QA.md](RELEASE-QA.md) | The list of checks that has to pass before a release goes out. |
| [screenshots/README.md](screenshots/README.md) | The eight pictures of the interface and how each one was taken. |
| [index.html](../site/index.html) | The landing page. |
| [../README.md](../README.md) | The front door: what it does and how to run it. |
| [../AGENTS.md](../AGENTS.md) | The commands, the layout of the tree, and the traps. |
| [../PRODUCT.md](../PRODUCT.md) | The product truth: the users, the constraints and the principles. |
| [../DESIGN.md](../DESIGN.md) | The visual system: the six palettes, the type scale and the components. |
| [../webui/README.md](../webui/README.md) | The internals of the web application. |

## Reading order

New here: [../README.md](../README.md), then
[architecture.md](architecture.md) for how the pieces fit together.

Changing the code: [architecture.md](architecture.md), then
[../AGENTS.md](../AGENTS.md) for the conventions and the traps.

Working on the interface: [../DESIGN.md](../DESIGN.md) holds the tokens,
and [LIB.md](LIB.md) lists the helpers the frontend has, so that a
function that already exists is found before it is written again.

Before a release: [RELEASE-QA.md](RELEASE-QA.md), then
[PUBLISHING.md](PUBLISHING.md) if the repository is going public.

## What is not here

There is no guide to the notes themselves. A note is Markdown, and
[FRONTMATTER.md](FRONTMATTER.md) says what may sit at the top of one.
