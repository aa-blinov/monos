import { z } from 'zod';
import { CloudError } from '../errors.js';
import { parseMultipartUpload, MAX_ARCHIVE_BYTES, streamZipToWritable } from './archive.js';
import { streamAttachmentUpload } from './upload-stream.js';
import { clampThumbWidth } from './thumbnails.js';
import { attachmentMimeForPath, isRenderableAttachment, MAX_ATTACHMENT_BYTES } from './service.js';
import { isValidPushEndpoint } from './web-push.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asyncRoute(handler) {
  return async (req, res, next) => {
    try { await handler(req, res, next); } catch (err) { next(err); }
  };
}

function sessionKeyOf(req) {
  return String(req.auth?.session?.tokenHash || req.auth?.session?.id || req.auth?.user?.id || '');
}

function validateUuid(req, res, next) {
  if (typeof req.params.id !== 'string' || !UUID_PATTERN.test(req.params.id)) {
    next(new CloudError(404, 'not_found', 'Note not found'));
    return;
  }
  next();
}

function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      next(new CloudError(400, 'invalid_request', 'Invalid request body'));
      return;
    }
    req.body = parsed.data;
    next();
  };
}

const metadataBody = z.object({
  title: z.string().optional(),
  category: z.string().optional(),
  tags: z.array(z.string()).optional(),
  date: z.string().nullable().optional(),
  pinned: z.boolean().optional(),
  favorite: z.boolean().optional(),
  content: z.string().optional(),
  baseVersion: z.string().optional(),
  base_version: z.string().optional(),
});

const propertyBody = z.object({
  key: z.string(),
  type: z.enum(['text', 'number', 'date', 'checkbox', 'list']).optional(),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]).optional(),
  remove: z.boolean().optional(),
});

const colorBody = z.object({ color: z.string().nullable().optional() });
const renameBody = z.object({ newName: z.string().optional(), new_name: z.string().optional() });
const moveBody = z.object({ target: z.string().optional(), targetFolder: z.string().optional() });
const duplicateBody = z.object({ suffix: z.string().optional() }).nullable().optional();
const folderBody = z.object({ path: z.string() });
const folderRenameBody = z.object({ path: z.string(), newName: z.string() });
const folderMoveBody = z.object({ source: z.string(), target: z.string() });
const folderIconBody = z.object({ path: z.string().optional(), icon: z.string().nullable().optional(), color: z.string().nullable().optional() });
const searchBody = z.object({ query: z.string().optional(), limit: z.number().int().optional(), offset: z.number().int().optional() });
const tagRenameBody = z.object({ from: z.string(), to: z.string() });
const tagDeleteBody = z.object({ tag: z.string() });
const bulkTagBody = z.object({ ids: z.array(z.string()).optional(), paths: z.array(z.string()).optional(), tag: z.string(), remove: z.boolean().optional() });
const passphraseBody = z.object({ passphrase: z.string() });
const linkMentionBody = z.object({ targetId: z.string().optional(), target: z.string().optional() });
const printBundleBody = z.object({ ids: z.array(z.string()).optional(), path: z.string().optional(), fileName: z.string().optional(), content: z.string().optional(), source: z.string().optional() });
const toggleTaskBody = z.object({ lineIndex: z.number().int().min(0).optional(), checked: z.boolean().optional(), todoCompleted: z.boolean().optional() });
const pushSubBody = z.object({ endpoint: z.string().url(), keys: z.object({ p256dh: z.string().min(10), auth: z.string().min(8) }) });
const pushDeleteBody = z.object({ endpoint: z.string().url() });
const shareNoteBody = z.object({
  expiresInDays: z.number().positive().max(3650).nullable().optional(),
  password: z.string().max(128).nullable().optional(),
  lang: z.enum(['ru', 'en']).optional(),
});
const sharePermissionSchema = z.enum(['read', 'comment', 'write']);
const sharePermissionUpdateBody = z.object({ permission: sharePermissionSchema }).strict();
const folderShareBody = z.object({ folderPath: z.string().min(1).max(300), email: z.string().email(), permission: sharePermissionSchema.optional() });
const noteCollaboratorBody = z.object({ email: z.string().email(), permission: sharePermissionSchema.optional() });
const sharedNoteUpdateBody = z.object({ content: z.string(), baseVersion: z.string().min(1) });
const sharedNoteCreateBody = z.object({ title: z.string().min(1).max(200), content: z.string().optional() });
const commentCreateBody = z.object({ body: z.string().min(1).max(4000), quote: z.string().max(500).optional(), parentId: z.string().nullable().optional() });
const commentUpdateBody = z.object({ body: z.string().min(1).max(4000).optional(), resolved: z.boolean().optional() });
const publicFolderShareBody = z.object({
  folderPath: z.string().min(1).max(300),
  title: z.string().max(120).optional(),
  password: z.string().max(128).nullable().optional(),
  expiresInDays: z.number().positive().max(3650).nullable().optional(),
  allowCopy: z.boolean().optional(),
  lang: z.enum(['ru', 'en']).optional(),
  customDomain: z.string().max(255).nullable().optional(),
});
const duplicateShareBody = z.object({
  kind: z.enum(['note', 'folder']),
  token: z.string().min(16).max(200),
  password: z.string().max(128).optional(),
  targetFolder: z.string().max(300).optional(),
});
const e2eeReplaceBody = z.object({ content: z.string(), baseVersion: z.string().min(1) });

export function registerParityVaultRoutes(router, { service, session, verified, origin, eventBus = null }) {
  // --- Server-Sent Events (live cross-device & MCP updates) ---
  router.get('/events', session, verified, (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    res.write(': connected\n\n');

    const keepAlive = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 25_000);
    keepAlive.unref?.();

    const finish = () => {
      clearInterval(keepAlive);
      unsubscribe();
      if (!res.writableEnded) res.end();
    };
    const unsubscribe = eventBus
      ? eventBus.subscribe(
          req.auth.user.id,
          (event) => {
            if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
          },
          finish,
        )
      : () => {};

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });
  // --- Notes count & extended note mutations ---
  router.get('/notes/count', session, verified, asyncRoute(async (req, res) => {
    const tag = typeof req.query.tag === 'string' ? req.query.tag : '';
    const favorite = req.query.favorite === '1' || req.query.favorite === 'true';
    const total = await service.countNotes({ userId: req.auth.user.id, tag, favorite, sessionKey: sessionKeyOf(req) });
    res.json({ total });
  }));

  router.get('/notes/suggest', session, verified, asyncRoute(async (req, res) => {
    const q = typeof req.query.q === 'string'
      ? req.query.q
      : (typeof req.query.query === 'string' ? req.query.query : '');
    const limit = req.query.limit ? Number(req.query.limit) : 15;
    res.json(await service.suggest({ userId: req.auth.user.id, query: q, limit, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/notes/resolve-link', session, verified, asyncRoute(async (req, res) => {
    const name = typeof req.query.name === 'string' ? req.query.name : '';
    const match = await service.resolveLink({ userId: req.auth.user.id, name, sessionKey: sessionKeyOf(req) });
    res.json({ found: Boolean(match), ...(match || {}) });
  }));

  router.get('/notes/broken-links', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getBrokenLinks({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/notes/table', session, verified, asyncRoute(async (req, res) => {
    const query = typeof req.query.query === 'string' ? req.query.query : '';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'modified';
    const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
    const limit = req.query.limit ? Number(req.query.limit) : 500;
    res.json(await service.getPropertyTable({ userId: req.auth.user.id, query, sort, dir, limit, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/bulk-tag', session, verified, origin, validateBody(bulkTagBody), asyncRoute(async (req, res) => {
    res.json(await service.bulkTag({
      userId: req.auth.user.id,
      ids: req.body.ids || [],
      paths: req.body.paths || [],
      tag: req.body.tag,
      remove: Boolean(req.body.remove),
      sessionKey: sessionKeyOf(req),
    }));
  }));

  router.put('/notes/:id/metadata', session, verified, origin, validateUuid, validateBody(metadataBody), asyncRoute(async (req, res) => {
    const patch = {
      ...req.body,
      baseVersion: req.body.baseVersion || req.body.base_version,
    };
    const note = await service.updateMetadata({ userId: req.auth.user.id, noteId: req.params.id, patch, sessionKey: sessionKeyOf(req) });
    res.json({ note, version: note.version, modified: note.updatedAt, title: note.name, tags: note.tags, content: note.content });
  }));

  router.put('/notes/:id/property', session, verified, origin, validateUuid, validateBody(propertyBody), asyncRoute(async (req, res) => {
    const note = await service.setProperty({
      userId: req.auth.user.id,
      noteId: req.params.id,
      key: req.body.key,
      type: req.body.type,
      value: req.body.value,
      remove: Boolean(req.body.remove),
      sessionKey: sessionKeyOf(req),
    });
    res.json({ note, properties: note.properties, version: note.version });
  }));

  router.post('/notes/:id/color', session, verified, origin, validateUuid, validateBody(colorBody), asyncRoute(async (req, res) => {
    res.json(await service.setNoteColor({ userId: req.auth.user.id, noteId: req.params.id, color: req.body.color ?? null }));
  }));

  router.post('/notes/:id/touch', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.touchNote({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.post('/notes/:id/rename', session, verified, origin, validateUuid, validateBody(renameBody), asyncRoute(async (req, res) => {
    const newName = req.body.newName ?? req.body.new_name ?? '';
    res.json(await service.renameNote({ userId: req.auth.user.id, noteId: req.params.id, newName, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/move', session, verified, origin, validateUuid, validateBody(moveBody), asyncRoute(async (req, res) => {
    const targetFolder = req.body.targetFolder ?? req.body.target ?? '';
    res.json(await service.moveNote({ userId: req.auth.user.id, noteId: req.params.id, targetFolder, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/duplicate', session, verified, origin, validateUuid, validateBody(duplicateBody), asyncRoute(async (req, res) => {
    const suffix = req.body?.suffix || 'copy';
    const note = await service.duplicateNote({ userId: req.auth.user.id, noteId: req.params.id, suffix, sessionKey: sessionKeyOf(req) });
    res.status(201).json({ note, id: note.id, path: `notes/${note.path}` });
  }));

  router.delete('/notes/:id', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    const permanent = req.query.permanent === '1' || req.query.permanent === 'true';
    res.json(await service.deleteNote({ userId: req.auth.user.id, noteId: req.params.id, permanent, sessionKey: sessionKeyOf(req) }));
  }));

  // --- Backlinks, mentions, neighbors, graph ---
  router.get('/notes/:id/backlinks', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getBacklinks({ userId: req.auth.user.id, noteId: req.params.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/notes/:id/unlinked-mentions', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getUnlinkedMentions({ userId: req.auth.user.id, noteId: req.params.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/link-mention', session, verified, origin, validateUuid, validateBody(linkMentionBody), asyncRoute(async (req, res) => {
    res.json(await service.linkMention({
      userId: req.auth.user.id,
      sourceId: req.params.id,
      targetId: req.body.targetId,
      targetName: req.body.target,
      sessionKey: sessionKeyOf(req),
    }));
  }));

  router.get('/notes/:id/neighbors', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getNeighbors({ userId: req.auth.user.id, noteId: req.params.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/graph', session, verified, asyncRoute(async (req, res) => {
    const includeOrphans = req.query.orphans !== '0' && req.query.orphans !== 'false';
    res.json(await service.getGraph({ userId: req.auth.user.id, includeOrphans, sessionKey: sessionKeyOf(req) }));
  }));

  // --- Locks ---
  router.post('/notes/:id/lock', session, verified, origin, validateUuid, validateBody(passphraseBody), asyncRoute(async (req, res) => {
    res.json(await service.lockNote({ userId: req.auth.user.id, noteId: req.params.id, passphrase: req.body.passphrase, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/unlock', session, verified, origin, validateUuid, validateBody(passphraseBody), asyncRoute(async (req, res) => {
    res.json(await service.unlockNote({ userId: req.auth.user.id, noteId: req.params.id, passphrase: req.body.passphrase, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/relock', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.relockNote({ userId: req.auth.user.id, noteId: req.params.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/unprotect', session, verified, origin, validateUuid, validateBody(passphraseBody), asyncRoute(async (req, res) => {
    res.json(await service.unprotectNote({ userId: req.auth.user.id, noteId: req.params.id, passphrase: req.body.passphrase, sessionKey: sessionKeyOf(req) }));
  }));

  // --- History ---
  router.get('/notes/:id/history', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.listHistory({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.get('/notes/:id/history/:version', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getHistoryRevision({ userId: req.auth.user.id, noteId: req.params.id, version: req.params.version, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/history/:version/restore', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    const note = await service.restoreHistoryRevision({ userId: req.auth.user.id, noteId: req.params.id, version: req.params.version, sessionKey: sessionKeyOf(req) });
    res.json({ note });
  }));

  // --- Trash ---
  router.get('/trash', session, verified, asyncRoute(async (req, res) => {
    const limit = req.query.limit ? Number(req.query.limit) : 200;
    res.json(await service.listTrash({ userId: req.auth.user.id, limit }));
  }));

  router.post('/trash/:id/restore', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.restoreTrash({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.delete('/trash/:id', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.deleteNote({ userId: req.auth.user.id, noteId: req.params.id, permanent: true, sessionKey: sessionKeyOf(req) }));
  }));

  // --- Tree & Folders ---
  router.get('/tree', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getTree({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/tree/children', session, verified, asyncRoute(async (req, res) => {
    const requestPath = typeof req.query.path === 'string' ? req.query.path : 'notes';
    const limit = req.query.limit === undefined ? 200 : Number(req.query.limit);
    const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    res.json(await service.getTreeChildren({ userId: req.auth.user.id, requestPath, limit, offset, cursor, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/directories', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listDirectories({ userId: req.auth.user.id }));
  }));

  router.post('/folders', session, verified, origin, validateBody(folderBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createFolder({ userId: req.auth.user.id, folderPath: req.body.path }));
  }));

  router.post('/folders/rename', session, verified, origin, validateBody(folderRenameBody), asyncRoute(async (req, res) => {
    res.json(await service.renameFolder({ userId: req.auth.user.id, folderPath: req.body.path, newName: req.body.newName, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/folders/move', session, verified, origin, validateBody(folderMoveBody), asyncRoute(async (req, res) => {
    res.json(await service.moveFolder({ userId: req.auth.user.id, sourcePath: req.body.source, targetPath: req.body.target, sessionKey: sessionKeyOf(req) }));
  }));

  router.delete('/folders', session, verified, origin, asyncRoute(async (req, res) => {
    const folderPath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(await service.deleteFolder({ userId: req.auth.user.id, folderPath }));
  }));

  router.post('/folders/icon', session, verified, origin, validateBody(folderIconBody), asyncRoute(async (req, res) => {
    const itemPath = req.body.path || (typeof req.query.path === 'string' ? req.query.path : '');
    res.json(await service.setFolderIcon({ userId: req.auth.user.id, itemPath, icon: req.body.icon, color: req.body.color }));
  }));

  // --- Tags, Categories, Search ---
  router.get('/tags', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listTags({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/tags/stats', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getTagStats({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/tags/rename', session, verified, origin, validateBody(tagRenameBody), asyncRoute(async (req, res) => {
    res.json(await service.renameTag({ userId: req.auth.user.id, from: req.body.from, to: req.body.to, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/tags/delete', session, verified, origin, validateBody(tagDeleteBody), asyncRoute(async (req, res) => {
    res.json(await service.deleteTag({ userId: req.auth.user.id, tag: req.body.tag, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/categories', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listCategories({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/search', session, verified, origin, validateBody(searchBody), asyncRoute(async (req, res) => {
    res.json(await service.search({
      userId: req.auth.user.id,
      query: req.body.query || '',
      limit: req.body.limit ?? 50,
      offset: req.body.offset ?? 0,
      sessionKey: sessionKeyOf(req),
    }));
  }));

  // --- Attachments ---
  router.post('/attachments', session, verified, origin, asyncRoute(async (req, res) => {
    const upload = await streamAttachmentUpload(req, {
      maxBytes: MAX_ATTACHMENT_BYTES,
      tmpDir: service.uploadTempDir || '',
    });
    try {
      const noteId = typeof req.query.noteId === 'string' ? req.query.noteId : undefined;
      const notePath = typeof req.query.notePath === 'string' ? req.query.notePath : undefined;
      const result = await service.uploadAttachment({
        userId: req.auth.user.id,
        noteId,
        notePath,
        name: upload.name,
        tempPath: upload.tempPath,
        size: upload.size,
        sha256: upload.sha256,
      });
      res.status(201).json(result);
    } finally {
      await upload.cleanup();
    }
  }));

  router.get('/attachments/all', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listAttachments({ userId: req.auth.user.id, orphansOnly: false, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/attachments/orphans', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listAttachments({ userId: req.auth.user.id, orphansOnly: true, sessionKey: sessionKeyOf(req) }));
  }));

  const parseByteRange = (rangeHeader, size) => {
    if (!rangeHeader || !rangeHeader.startsWith('bytes=') || size <= 0) return null;
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) return 'invalid';
    const [, rawStart, rawEnd] = match;
    if (rawStart === '' && rawEnd === '') return 'invalid';
    if (rawStart === '') {
      const suffix = Number.parseInt(rawEnd, 10);
      if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
      return { start: Math.max(0, size - suffix), end: size - 1 };
    }
    const start = Number.parseInt(rawStart, 10);
    const end = rawEnd === '' ? size - 1 : Math.min(size - 1, Number.parseInt(rawEnd, 10));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) return 'invalid';
    return { start, end };
  };

  const serveAttachmentRaw = asyncRoute(async (req, res) => {
    const attachmentPath = typeof req.query.path === 'string' ? req.query.path : '';
    const info = await service.getAttachmentStreamInfo({ userId: req.auth.user.id, attachmentPath });
    const { item, size } = info;
    const mime = attachmentMimeForPath(item.name);
    const etag = `"${item.blobId}-${size}"`;
    res.set('ETag', etag);
    res.set('Cache-Control', req.query.v ? 'private, max-age=31536000, immutable' : 'private, max-age=3600');
    res.set('Accept-Ranges', 'bytes');
    res.set('Content-Type', mime);
    res.set('X-Content-Type-Options', 'nosniff');
    if (item.name.toLowerCase().endsWith('.svg')) {
      res.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
    }
    if (!isRenderableAttachment(item.name)) {
      res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(item.name)}`);
    }
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }

    const range = parseByteRange(req.headers.range, size);
    if (range === 'invalid') {
      res.set('Content-Range', `bytes */${size}`);
      res.status(416).end();
      return;
    }
    if (range) {
      res.status(206);
      res.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
      res.set('Content-Length', String(range.end - range.start + 1));
    } else {
      res.set('Content-Length', String(size));
    }

    const stream = info.createStream(range || undefined);
    if (stream) {
      stream.on('error', () => {
        if (!res.headersSent) res.status(404).end();
        else res.destroy();
      });
      stream.pipe(res);
      return;
    }
    const buf = await info.readBuffer();
    if (!buf) throw new CloudError(404, 'not_found', 'Attachment data not found');
    res.send(range ? buf.subarray(range.start, range.end + 1) : buf);
  });

  const serveAttachmentThumb = asyncRoute(async (req, res, next) => {
    const attachmentPath = typeof req.query.path === 'string' ? req.query.path : '';
    const width = clampThumbWidth(req.query.w);
    const cacheHeader = req.query.v ? 'private, max-age=31536000, immutable' : 'private, max-age=3600';
    const preInfo = await service.getAttachmentStreamInfo({ userId: req.auth.user.id, attachmentPath });
    const thumbEtag = `"thumb-${preInfo.item.blobId}-${width}"`;
    res.set('ETag', thumbEtag);
    res.set('Cache-Control', cacheHeader);
    if (req.headers['if-none-match'] === thumbEtag) {
      res.status(304).end();
      return;
    }
    const { item, thumb } = await service.getAttachmentThumb({
      userId: req.auth.user.id,
      attachmentPath,
      width,
    });
    if (thumb.kind === 'none') {
      throw new CloudError(404, 'no_preview', 'No preview available for this file');
    }
    if (thumb.kind === 'resized') {
      res.set('Content-Type', thumb.mime);
      res.set('Content-Length', String(thumb.data.length));
      res.set('Cache-Control', cacheHeader);
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('X-Thumbnail', 'resized');
      res.set('ETag', `"thumb-${item.blobId}-${width}"`);
      res.send(thumb.data);
      return;
    }
    res.set('X-Thumbnail', 'original');
    res.set('Cache-Control', cacheHeader);
    return serveAttachmentRaw(req, res, next);
  });

  router.get('/attachments/raw', session, verified, serveAttachmentRaw);
  router.get('/attachments/thumb', session, verified, serveAttachmentThumb);

  router.post('/attachments/rename', session, verified, origin, asyncRoute(async (req, res) => {
    const { path: itemPath, newName } = req.body || {};
    res.json(await service.renameAttachment({ userId: req.auth.user.id, attachmentPath: itemPath, newName }));
  }));

  router.post('/attachments/delete', session, verified, origin, asyncRoute(async (req, res) => {
    const paths = Array.isArray(req.body?.paths) ? req.body.paths : [];
    res.json(await service.deleteAttachments({ userId: req.auth.user.id, paths }));
  }));

  router.get('/attachments/trash', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listAttachmentTrash({ userId: req.auth.user.id }));
  }));

  router.post('/attachments/restore', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.restoreAttachments({ userId: req.auth.user.id, batchId: req.body?.batchId, paths: req.body?.paths }));
  }));

  // --- Templates, Saved Searches, Preferences ---
  router.get('/templates', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getTemplates({ userId: req.auth.user.id }));
  }));

  router.put('/templates', session, verified, origin, asyncRoute(async (req, res) => {
    const customTemplates = Array.isArray(req.body?.customTemplates) ? req.body.customTemplates : [];
    const hiddenLibraryTemplateIds = Array.isArray(req.body?.hiddenLibraryTemplateIds) ? req.body.hiddenLibraryTemplateIds : [];
    res.json(await service.setTemplates({ userId: req.auth.user.id, data: { customTemplates, hiddenLibraryTemplateIds } }));
  }));

  router.get('/saved-searches', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getSavedSearches({ userId: req.auth.user.id }));
  }));

  router.put('/saved-searches', session, verified, origin, asyncRoute(async (req, res) => {
    const list = Array.isArray(req.body) ? req.body : [];
    res.json(await service.setSavedSearches({ userId: req.auth.user.id, data: list }));
  }));

  router.get('/preferences', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getPreferences({ userId: req.auth.user.id }));
  }));

  router.put('/preferences', session, verified, origin, asyncRoute(async (req, res) => {
    const data = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    res.json(await service.setPreferences({ userId: req.auth.user.id, data }));
  }));

  router.put('/notes/:id/e2ee-content', session, verified, origin, validateUuid, validateBody(e2eeReplaceBody), asyncRoute(async (req, res) => {
    const note = await service.replaceE2eeNote({
      userId: req.auth.user.id,
      noteId: req.params.id,
      content: req.body.content,
      baseVersion: req.body.baseVersion,
    });
    res.json({ note });
  }));

  // --- Tasks, To-Do & Web Push ---
  router.get('/tasks', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getTasks({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/toggle-task', session, verified, origin, validateUuid, validateBody(toggleTaskBody), asyncRoute(async (req, res) => {
    res.json(await service.toggleTask({
      userId: req.auth.user.id,
      noteId: req.params.id,
      lineIndex: req.body.lineIndex,
      checked: req.body.checked,
      todoCompleted: req.body.todoCompleted,
      sessionKey: sessionKeyOf(req),
    }));
  }));

  router.get('/push/vapid-public-key', session, verified, asyncRoute(async (_req, res) => {
    res.json(service.getVapidPublicKey());
  }));

  router.post('/push/subscribe', session, verified, origin, validateBody(pushSubBody), asyncRoute(async (req, res) => {
    if (!isValidPushEndpoint(req.body.endpoint)) {
      throw new CloudError(400, 'invalid_endpoint', 'Push endpoint must be a public HTTPS URL');
    }
    const sub = service.subscribePush({
      userId: req.auth.user.id,
      subscription: req.body,
      userAgent: String(req.get('user-agent') || '').slice(0, 200) || null,
    });
    res.status(201).json({ id: sub.id, endpoint: sub.endpoint });
  }));

  router.delete('/push/subscribe', session, verified, origin, validateBody(pushDeleteBody), asyncRoute(async (req, res) => {
    res.json(service.unsubscribePush({ userId: req.auth.user.id, endpoint: req.body.endpoint }));
  }));

  router.post('/push/test', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.sendTestPush({ userId: req.auth.user.id }));
  }));

  // --- Public Note Shares ---
  router.get('/notes/:id/share', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getNoteShare({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.post('/notes/:id/share', session, verified, origin, validateUuid, validateBody(shareNoteBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createNoteShare({
      userId: req.auth.user.id,
      noteId: req.params.id,
      expiresInDays: req.body.expiresInDays ?? null,
      password: req.body.password || null,
      lang: req.body.lang || 'ru',
    }));
  }));

  router.delete('/notes/:id/share', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.deleteNoteShare({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  // --- Shared Individual Notes Between Users ---
  router.get('/notes/:id/collaborators', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.listNoteCollaborators({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.post('/notes/:id/collaborators', session, verified, origin, validateUuid, validateBody(noteCollaboratorBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createNoteCollaborator({
      userId: req.auth.user.id,
      ownerEmail: req.auth.user.email,
      noteId: req.params.id,
      email: req.body.email,
      permission: req.body.permission || 'read',
    }));
  }));

  router.patch('/notes/:id/collaborators/:shareId', session, verified, origin, validateUuid, validateBody(sharePermissionUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateNoteCollaborator({
      userId: req.auth.user.id,
      noteId: req.params.id,
      shareId: req.params.shareId,
      permission: req.body.permission,
    }));
  }));

  router.delete('/notes/:id/collaborators/:shareId', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.deleteNoteCollaborator({
      userId: req.auth.user.id,
      noteId: req.params.id,
      shareId: req.params.shareId,
    }));
  }));

  router.get('/shares/notes', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listNoteUserShares({ userId: req.auth.user.id }));
  }));

  router.delete('/shares/notes/:shareId', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.deleteNoteUserShare({ userId: req.auth.user.id, shareId: req.params.shareId }));
  }));

  router.get('/shared-notes/:shareId', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.readSharedNote({ userId: req.auth.user.id, noteShareId: req.params.shareId }));
  }));

  router.put('/shared-notes/:shareId', session, verified, origin, validateBody(sharedNoteUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateSharedNote({
      userId: req.auth.user.id,
      noteShareId: req.params.shareId,
      content: req.body.content,
      baseVersion: req.body.baseVersion,
    }));
  }));

  router.get('/shared-notes/:shareId/attachments/raw', session, verified, asyncRoute(async (req, res) => {
    const attachmentPath = typeof req.query.path === 'string' ? req.query.path : '';
    const { item, data } = await service.getSharedNoteAttachmentBlob({
      userId: req.auth.user.id,
      noteShareId: req.params.shareId,
      attachmentPath,
    });
    res.set('Content-Type', attachmentMimeForPath(item.name));
    res.set('Cache-Control', 'private, max-age=300');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(data);
  }));

  router.post('/shared-notes/:shareId/attachments', session, verified, origin, asyncRoute(async (req, res) => {
    const upload = await streamAttachmentUpload(req, {
      maxBytes: MAX_ATTACHMENT_BYTES,
      tmpDir: service.uploadTempDir || '',
    });
    try {
      const result = await service.uploadSharedNoteAttachment({
        userId: req.auth.user.id,
        noteShareId: req.params.shareId,
        name: upload.name,
        tempPath: upload.tempPath,
        size: upload.size,
        sha256: upload.sha256,
      });
      res.status(201).json(result);
    } finally {
      await upload.cleanup();
    }
  }));

  router.get('/shared-notes/:shareId/comments', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listComments({ userId: req.auth.user.id, noteShareId: req.params.shareId }));
  }));

  router.post('/shared-notes/:shareId/comments', session, verified, origin, validateBody(commentCreateBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createComment({
      userId: req.auth.user.id,
      authorEmail: req.auth.user.email,
      noteShareId: req.params.shareId,
      body: req.body.body,
      quote: req.body.quote || '',
      parentId: req.body.parentId || null,
    }));
  }));

  router.patch('/shared-notes/:shareId/comments/:commentId', session, verified, origin, validateBody(commentUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateComment({
      userId: req.auth.user.id,
      actorEmail: req.auth.user.email,
      noteShareId: req.params.shareId,
      commentId: req.params.commentId,
      body: req.body.body,
      resolved: req.body.resolved,
    }));
  }));

  router.delete('/shared-notes/:shareId/comments/:commentId', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.deleteComment({
      userId: req.auth.user.id,
      noteShareId: req.params.shareId,
      commentId: req.params.commentId,
    }));
  }));

  // --- Shared Folders Between Users ---
  router.get('/shares/folders', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listFolderShares({ userId: req.auth.user.id }));
  }));

  router.post('/shares/folders', session, verified, origin, validateBody(folderShareBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createFolderShare({
      userId: req.auth.user.id,
      ownerEmail: req.auth.user.email,
      folderPath: req.body.folderPath,
      email: req.body.email,
      permission: req.body.permission || 'read',
    }));
  }));

  router.patch('/shares/folders/:id', session, verified, origin, validateBody(sharePermissionUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateFolderShare({
      userId: req.auth.user.id,
      shareId: req.params.id,
      permission: req.body.permission,
    }));
  }));

  router.delete('/shares/folders/:id', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.deleteFolderShare({ userId: req.auth.user.id, shareId: req.params.id }));
  }));

  router.get('/shared/:shareId/notes', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listSharedFolderNotes({ userId: req.auth.user.id, shareId: req.params.shareId }));
  }));

  router.get('/shared/:shareId/notes/:noteId', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.readSharedFolderNote({ userId: req.auth.user.id, shareId: req.params.shareId, noteId: req.params.noteId }));
  }));

  router.put('/shared/:shareId/notes/:noteId', session, verified, origin, validateBody(sharedNoteUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateSharedFolderNote({
      userId: req.auth.user.id,
      shareId: req.params.shareId,
      noteId: req.params.noteId,
      content: req.body.content,
      baseVersion: req.body.baseVersion,
    }));
  }));

  router.post('/shared/:shareId/notes', session, verified, origin, validateBody(sharedNoteCreateBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createSharedFolderNote({
      userId: req.auth.user.id,
      shareId: req.params.shareId,
      title: req.body.title,
      content: req.body.content || '',
    }));
  }));

  router.get('/shared/:shareId/attachments/raw', session, verified, asyncRoute(async (req, res) => {
    const attachmentPath = typeof req.query.path === 'string' ? req.query.path : '';
    const { item, data } = await service.getSharedFolderAttachmentBlob({
      userId: req.auth.user.id,
      shareId: req.params.shareId,
      attachmentPath,
    });
    res.set('Content-Type', attachmentMimeForPath(item.name));
    res.set('Cache-Control', 'private, max-age=300');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(data);
  }));

  router.post('/shared/:shareId/attachments', session, verified, origin, asyncRoute(async (req, res) => {
    const upload = await streamAttachmentUpload(req, {
      maxBytes: MAX_ATTACHMENT_BYTES,
      tmpDir: service.uploadTempDir || '',
    });
    try {
      const noteId = typeof req.query.noteId === 'string' ? req.query.noteId : undefined;
      const result = await service.uploadSharedFolderAttachment({
        userId: req.auth.user.id,
        shareId: req.params.shareId,
        noteId,
        name: upload.name,
        tempPath: upload.tempPath,
        size: upload.size,
        sha256: upload.sha256,
      });
      res.status(201).json(result);
    } finally {
      await upload.cleanup();
    }
  }));

  // --- Threaded Note Comments & @mentions ---
  router.get('/notes/:id/comments', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.listComments({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.post('/notes/:id/comments', session, verified, origin, validateUuid, validateBody(commentCreateBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createComment({
      userId: req.auth.user.id,
      authorEmail: req.auth.user.email,
      noteId: req.params.id,
      body: req.body.body,
      quote: req.body.quote || '',
      parentId: req.body.parentId || null,
    }));
  }));

  router.patch('/notes/:id/comments/:commentId', session, verified, origin, validateUuid, validateBody(commentUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateComment({
      userId: req.auth.user.id,
      actorEmail: req.auth.user.email,
      noteId: req.params.id,
      commentId: req.params.commentId,
      body: req.body.body,
      resolved: req.body.resolved,
    }));
  }));

  router.delete('/notes/:id/comments/:commentId', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.deleteComment({
      userId: req.auth.user.id,
      noteId: req.params.id,
      commentId: req.params.commentId,
    }));
  }));

  router.get('/shared/:shareId/notes/:noteId/comments', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listComments({ userId: req.auth.user.id, noteId: req.params.noteId, shareId: req.params.shareId }));
  }));

  router.post('/shared/:shareId/notes/:noteId/comments', session, verified, origin, validateBody(commentCreateBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createComment({
      userId: req.auth.user.id,
      authorEmail: req.auth.user.email,
      noteId: req.params.noteId,
      shareId: req.params.shareId,
      body: req.body.body,
      quote: req.body.quote || '',
      parentId: req.body.parentId || null,
    }));
  }));

  router.patch('/shared/:shareId/notes/:noteId/comments/:commentId', session, verified, origin, validateBody(commentUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateComment({
      userId: req.auth.user.id,
      actorEmail: req.auth.user.email,
      noteId: req.params.noteId,
      shareId: req.params.shareId,
      commentId: req.params.commentId,
      body: req.body.body,
      resolved: req.body.resolved,
    }));
  }));

  router.delete('/shared/:shareId/notes/:noteId/comments/:commentId', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.deleteComment({
      userId: req.auth.user.id,
      noteId: req.params.noteId,
      shareId: req.params.shareId,
      commentId: req.params.commentId,
    }));
  }));

  // --- Notifications (Inbox) ---
  router.get('/notifications', session, verified, asyncRoute(async (req, res) => {
    const unreadOnly = req.query.unread === '1' || req.query.unread === 'true';
    const limit = Number(req.query.limit) || 50;
    res.json(await service.listNotifications({ userId: req.auth.user.id, unreadOnly, limit }));
  }));

  router.post('/notifications/read-all', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.markAllNotificationsRead({ userId: req.auth.user.id }));
  }));

  router.post('/notifications/:id/read', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.markNotificationRead({ userId: req.auth.user.id, notificationId: req.params.id }));
  }));

  // --- Public Folder Mini-Sites & Duplicate ---
  router.get('/shares/public-folders', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listPublicFolderShares({ userId: req.auth.user.id }));
  }));

  router.post('/shares/public-folders', session, verified, origin, validateBody(publicFolderShareBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createPublicFolderShare({
      userId: req.auth.user.id,
      folderPath: req.body.folderPath,
      title: req.body.title || '',
      password: req.body.password || null,
      expiresInDays: req.body.expiresInDays ?? null,
      allowCopy: req.body.allowCopy !== false,
      lang: req.body.lang || 'ru',
      customDomain: req.body.customDomain ?? null,
    }));
  }));

  router.delete('/shares/public-folders', session, verified, origin, asyncRoute(async (req, res) => {
    const folderPath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(await service.deletePublicFolderShare({ userId: req.auth.user.id, folderPath }));
  }));

  router.post('/shares/duplicate', session, verified, origin, validateBody(duplicateShareBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.duplicatePublicShare({
      userId: req.auth.user.id,
      kind: req.body.kind,
      token: req.body.token,
      password: req.body.password || '',
      targetFolder: req.body.targetFolder || '',
    }));
  }));

  // --- OCR Status & Reindex ---
  router.get('/ocr/status', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getOcrStatus({ userId: req.auth.user.id }));
  }));

  router.post('/ocr/reindex', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.reindexOcr({ userId: req.auth.user.id }));
  }));

  // --- Print & Point Export ---
  const PRINT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https: http:; font-src 'self'; script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

  router.get('/print/note', session, verified, asyncRoute(async (req, res) => {
    const noteId = typeof req.query.id === 'string' ? req.query.id : undefined;
    const notePath = typeof req.query.path === 'string' ? req.query.path : undefined;
    const autoPrint = req.query.autoprint === '1' || req.query.autoprint === 'true';
    const html = await service.printNote({ userId: req.auth.user.id, noteId, notePath, sessionKey: sessionKeyOf(req), autoPrint });
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Content-Security-Policy', PRINT_CSP);
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(html);
  }));

  router.get('/print/tree', session, verified, asyncRoute(async (req, res) => {
    const folderPath = typeof req.query.path === 'string' ? req.query.path : '';
    const html = await service.printTree({ userId: req.auth.user.id, folderPath, sessionKey: sessionKeyOf(req) });
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Content-Security-Policy', PRINT_CSP);
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(html);
  }));

  router.post('/print/bundle', session, verified, origin, validateBody(printBundleBody), asyncRoute(async (req, res) => {
    const singleId = Array.isArray(req.body.ids) && req.body.ids.length === 1 ? req.body.ids[0] : undefined;
    if (singleId || req.body.fileName || req.body.content !== undefined) {
      const zip = await service.buildNoteExportBundleZip({
        userId: req.auth.user.id,
        noteId: singleId,
        notePath: req.body.path || undefined,
        fileName: req.body.fileName || '',
        content: req.body.content ?? null,
        sessionKey: sessionKeyOf(req),
      });
      if (!zip) {
        res.status(204).end();
        return;
      }
      res.set('Content-Type', 'application/zip');
      res.set('X-Bundle-Name', encodeURIComponent(zip.zipName));
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(zip.buffer);
      return;
    }
    const html = await service.printTree({ userId: req.auth.user.id, folderPath: req.body.path || '', ids: req.body.ids || null, sessionKey: sessionKeyOf(req) });
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Content-Security-Policy', PRINT_CSP);
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(html);
  }));

  // --- Transfer (Versioned ZIP Export / Folder Export / Multi-format Import) ---
  router.get('/backup/export', session, verified, asyncRoute(async (req, res) => {
    const folderPath = typeof req.query.folder === 'string' ? req.query.folder : '';
    const stamp = new Date().toISOString().slice(0, 10);
    const slug = folderPath
      ? folderPath.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'folder'
      : '';
    const fileName = slug ? `monos-folder-${slug}-${stamp}.zip` : `monos-cloud-${stamp}.zip`;
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="${fileName}"`);
    res.set('X-Content-Type-Options', 'nosniff');
    await streamZipToWritable(service.exportArchiveEntries({ userId: req.auth.user.id, folderPath }), res);
  }));

  const extractArchiveUpload = (req) => {
    const contentType = String(req.headers['content-type'] || '');
    const headerName = String(req.get('X-File-Name') || '');
    if (contentType.includes('multipart/form-data')) {
      const { files } = parseMultipartUpload(req, { maxBytes: MAX_ARCHIVE_BYTES });
      const archive = files.archive;
      if (!archive) throw new CloudError(400, 'invalid_request', 'Archive file is required');
      return { buffer: archive.data, filename: archive.filename || headerName };
    }
    if (Buffer.isBuffer(req.body)) return { buffer: req.body, filename: headerName };
    throw new CloudError(400, 'invalid_request', 'Expected ZIP, JEX, or ENEX archive upload');
  };

  router.post('/backup/import/preview', session, verified, origin, asyncRoute(async (req, res) => {
    const { buffer, filename } = extractArchiveUpload(req);
    const preview = await service.inspectImportArchive({ userId: req.auth.user.id, buffer, filename });
    res.json({
      format: preview.format,
      formatVersion: preview.manifest.formatVersion,
      direction: preview.manifest.direction || null,
      notesCount: preview.notesCount,
      attachmentsCount: preview.attachmentsCount,
      relinkedCount: preview.relinkedCount,
      unresolved: preview.unresolved,
      collisions: preview.collisions,
      skipped: preview.skipped,
      totalBytes: preview.totalBytes,
    });
  }));

  router.post('/backup/import', session, verified, origin, asyncRoute(async (req, res) => {
    const { buffer, filename } = extractArchiveUpload(req);
    res.json(await service.importArchive({ userId: req.auth.user.id, buffer, filename }));
  }));
}
