# Screenshots

The eight pictures of the Monos Cloud interface, and where each one comes from.

The files themselves sit one folder up in `site/media/`. `README.md` embeds them
directly from there, and `site/index.html` uses `monos-dashboard.png` for Open
Graph metadata.

| Picture | What it shows |
| --- | --- |
| [../../site/media/monos-dashboard.png](../../site/media/monos-dashboard.png) | The board, with recent notes as cards. |
| [../../site/media/monos-editor.png](../../site/media/monos-editor.png) | The editor on a note, with its formatting toolbar and bottom property bar. |
| [../../site/media/monos-search.png](../../site/media/monos-search.png) | Search results with matched words highlighted. |
| [../../site/media/monos-quick-switcher.png](../../site/media/monos-quick-switcher.png) | The quick switcher listing matching notes and templates. |
| [../../site/media/monos-sharing.png](../../site/media/monos-sharing.png) | The sharing dialog with collaborator permissions and a public link. |
| [../../site/media/monos-templates.png](../../site/media/monos-templates.png) | The template manager. |
| [../../site/media/monos-settings.png](../../site/media/monos-settings.png) | The settings screen with the six editorial palettes. |
| [../../site/media/monos-mobile.png](../../site/media/monos-mobile.png) | The board on a phone-sized viewport (`390×844`). |

## How they were taken

`scripts/capture-site-screenshots.mjs` starts an isolated in-memory Monos Cloud
API server on port `8137` and a Vite Cloud dev server (`cloud.html`) on port
`5187`, bootstraps a demo owner, seeds sample notes, templates, and a public
share link, and captures all eight screens with Playwright Chromium using the
default **Washi** light palette. Nothing on disk or in production is touched.

```bash
node scripts/capture-site-screenshots.mjs
```

## Notes on each capture

- **The board (`monos-dashboard.png`)**: main board view with cards, folders, and tags.
- **The editor (`monos-editor.png`)**: `Launch Plan` opened with the sidebar, formatting bar, and properties table.
- **Search results (`monos-search.png`)**: full-text query matching across titles, tags, and bodies.
- **Quick switcher (`monos-quick-switcher.png`)**: `Cmd/Ctrl+O` modal filtering notes and templates.
- **Sharing (`monos-sharing.png`)**: share modal showing public link publishing and collaborator roles.
- **Templates (`monos-templates.png`)**: built-in library and custom reusable templates.
- **Settings (`monos-settings.png`)**: Appearance section showing language, mode, and the six Monos palettes (`Washi`, `Canvas`, `Fjord`, `Grove`, `Indigo`, `Clay`).
- **Mobile (`monos-mobile.png`)**: responsive single-column board at `390×844`.
