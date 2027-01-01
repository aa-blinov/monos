# Monos Clipper

Browser extension (Manifest V3) that saves articles as Markdown, selections, bookmarks, and screenshots straight into your **Monos Cloud** vault.

## How it works

The extension talks directly to your Monos Cloud server over HTTPS:

```
POST https://monos.blinov.monster/api/cloud/clip
Authorization: Bearer <token>
Content-Type: application/json
```

Folder autocomplete loads from `GET /api/cloud/clip/folders` with the same bearer token. You can point the extension at your own self-hosted Monos Cloud origin; optional host permissions are requested only when you clip to a custom domain.

## Install

The extension is unpacked — there is no store build.

1. In Monos Cloud, open **Settings → MCP / Integrations** and create a bearer token.
2. Open your browser's extension page:
   - Chrome / Edge: `chrome://extensions`
   - Firefox: `about:debugging#/runtime/this-firefox`
3. Turn on developer mode, choose **Load unpacked** / **Load Temporary Add-on**, and select this `clipper/` directory.
4. Click the extension icon, keep `https://monos.blinov.monster` (or paste your self-hosted URL), paste your token, and choose **Article (MD)**, **Selection**, **Bookmark**, or **Screenshot**.

## What it saves

Notes land in the folder you specify (`clips` by default) with tags, `sourceUrl`, extracted Markdown, and optional inline images stored as vault attachments in S3.

## Rotating the token

Revoke the token and issue a new one in **Settings → MCP / Integrations** inside Monos Cloud.

## Files

| File | Purpose |
|---|---|
| `manifest.json` | MV3 manifest targeting Monos Cloud with optional host permissions for self-hosted origins |
| `popup.html` / `popup.css` / `popup.js` | Popup UI, folder autocomplete, Markdown extraction, image capture, and Cloud API upload |
| `background.js` | Service worker handling visible-tab screenshot capture |
| `icon.svg` | Copied from the application icon |
