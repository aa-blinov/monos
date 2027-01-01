import { fileNameProblem } from './file-name.js';
import { markdownLinkPath } from './attachments.js';
import { isNoteExistsError, isTrashedNameClash } from './vault/conflict.js';

/** A name any system accepts, out of whatever another app called what it sent. */
export function sharedNoteTitle(raw, fallback) {
  const clean = Array.from(String(raw ?? '').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' '))
    .slice(0, 80).join('').replace(/^[\s.]+|[\s.]+$/g, '');
  return fileNameProblem(clean) ? fallback : clean;
}

/** Creates under the first free name: `Title`, `Title 2`, `Title 3`. */
export async function createUnderFreeTitle(create, title) {
  for (let i = 1; ; i += 1) {
    try {
      return await create(i === 1 ? title : `${title} ${i}`);
    } catch (err) {
      if (i >= 100 || !(isNoteExistsError(err) || isTrashedNameClash(err))) throw err;
    }
  }
}

/**
 * Saves what another app shared as one note. `share` is mutated as the work advances, so a retry after
 * a failure goes on from the same note and the same file instead of starting over.
 */
export async function saveSharedNote(share, { create, upload, save, fallbackTitle = 'Shared note' }) {
  const files = share.files || [];
  const firstName = String(files[0]?.name || '').replace(/\.[^.]+$/, '');
  const title = sharedNoteTitle(
    share.title || String(share.text || '').trim().split(/\r?\n/)[0] || firstName,
    fallbackTitle,
  );
  share.links ??= [];
  // Plain text goes in with the note itself: one request, nothing to lose halfway.
  share.created ??= await createUnderFreeTitle((name) => create({
    title: name,
    content: !files.length && share.text ? `${share.text}\n` : '',
  }), title);
  for (let i = share.links.length; i < files.length; i += 1) {
    const { name: rawName, mime = 'application/octet-stream', base64 } = files[i];
    const name = String(rawName || `file-${i + 1}`).trim();
    const bytes = Uint8Array.from(atob(String(base64 || '')), (ch) => ch.charCodeAt(0));
    const att = await upload(share.created, new File([bytes], name, { type: mime }), name);
    const rel = att?.relativePath || `_attachments/${name}`;
    share.links.push(`${mime.startsWith('image/') ? '!' : ''}[${name.replace(/[[\]]/g, '')}](${markdownLinkPath(rel)})`);
  }
  if (share.links.length && !share.saved) {
    await save(share.created, `${[share.text, ...share.links].filter(Boolean).join('\n\n')}\n`);
    share.saved = true;
  }
  return share.created;
}
