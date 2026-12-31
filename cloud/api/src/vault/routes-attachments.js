import { CloudError } from '../errors.js';
import { clampThumbWidth } from './thumbnails.js';
import { MAX_ATTACHMENT_BYTES } from './service.js';
import { asyncRoute, parseByteRange, sessionKeyOf, setSafeAttachmentHeaders, withAttachmentUpload } from '../http/route-helpers.js';

export function registerAttachmentRoutes(router, { service, session, verified, origin }) {
  router.post('/attachments', session, verified, origin, withAttachmentUpload(service.uploadTempDir, async (req, res, upload) => {
    const result = await service.uploadAttachment({
      userId: req.auth.user.id,
      noteId: typeof req.query.noteId === 'string' ? req.query.noteId : undefined,
      notePath: typeof req.query.notePath === 'string' ? req.query.notePath : undefined,
      name: upload.name,
      tempPath: upload.tempPath,
      size: upload.size,
      sha256: upload.sha256,
    });
    res.status(201).json(result);
  }, MAX_ATTACHMENT_BYTES));

  router.get('/attachments/all', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listAttachments({ userId: req.auth.user.id, orphansOnly: false, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/attachments/orphans', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listAttachments({ userId: req.auth.user.id, orphansOnly: true, sessionKey: sessionKeyOf(req) }));
  }));

  const serveAttachmentRaw = asyncRoute(async (req, res) => {
    const attachmentPath = typeof req.query.path === 'string' ? req.query.path : '';
    const info = await service.getAttachmentStreamInfo({ userId: req.auth.user.id, attachmentPath });
    const { item, size } = info;
    const etag = `"${item.blobId}-${size}"`;
    res.set('ETag', etag);
    res.set('Accept-Ranges', 'bytes');
    setSafeAttachmentHeaders(res, item.name, { cacheControl: req.query.v ? 'private, max-age=31536000, immutable' : 'private, max-age=3600' });
    if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }

    const range = parseByteRange(req.headers.range, size);
    if (range === 'invalid') { res.set('Content-Range', `bytes */${size}`); res.status(416).end(); return; }
    if (range) {
      res.status(206);
      res.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
      res.set('Content-Length', String(range.end - range.start + 1));
    } else {
      res.set('Content-Length', String(size));
    }

    const stream = await info.createStream(range || undefined);
    if (stream) {
      stream.on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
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
    if (req.headers['if-none-match'] === thumbEtag) { res.status(304).end(); return; }
    const { item, thumb } = await service.getAttachmentThumb({ userId: req.auth.user.id, attachmentPath, width });
    if (thumb.kind === 'none') throw new CloudError(404, 'no_preview', 'No preview available for this file');
    if (thumb.kind === 'resized') {
      setSafeAttachmentHeaders(res, item.name, { mime: thumb.mime, cacheControl: cacheHeader });
      res.set('Content-Length', String(thumb.data.length));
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
    res.json(await service.renameAttachment({ userId: req.auth.user.id, attachmentPath: req.body?.path, newName: req.body?.newName }));
  }));

  router.post('/attachments/delete', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.deleteAttachments({ userId: req.auth.user.id, paths: Array.isArray(req.body?.paths) ? req.body.paths : [] }));
  }));

  router.get('/attachments/trash', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listAttachmentTrash({ userId: req.auth.user.id }));
  }));

  router.post('/attachments/restore', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.restoreAttachments({ userId: req.auth.user.id, batchId: req.body?.batchId, paths: req.body?.paths }));
  }));

  router.get('/ocr/status', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getOcrStatus({ userId: req.auth.user.id }));
  }));

  router.post('/ocr/reindex', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.reindexOcr({ userId: req.auth.user.id }));
  }));
}
