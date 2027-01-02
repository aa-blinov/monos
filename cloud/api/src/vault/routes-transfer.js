import { z } from 'zod';
import { CloudError } from '../errors.js';
import { MAX_ARCHIVE_BYTES, parseMultipartUpload, streamZipToWritable } from './archive.js';
import { asyncRoute, sessionKeyOf, validateBody } from '../http/route-helpers.js';

const PRINT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https: http:; font-src 'self'; script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const printBundleBody = z.object({ ids: z.array(z.string()).optional(), path: z.string().optional(), fileName: z.string().optional(), content: z.string().optional(), source: z.string().optional() });

function sendPrintHtml(res, html) {
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.set('Content-Security-Policy', PRINT_CSP);
  res.set('X-Content-Type-Options', 'nosniff');
  res.send(html);
}

function extractArchiveUpload(req) {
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
}

export function registerTransferRoutes(router, { service, session, verified, origin }) {
  router.get('/print/note', session, verified, asyncRoute(async (req, res) => {
    const html = await service.printNote({
      userId: req.auth.user.id,
      noteId: typeof req.query.id === 'string' ? req.query.id : undefined,
      notePath: typeof req.query.path === 'string' ? req.query.path : undefined,
      sessionKey: sessionKeyOf(req),
      appearance: req.query.appearance,
      autoPrint: req.query.autoprint === '1' || req.query.autoprint === 'true',
    });
    sendPrintHtml(res, html);
  }));

  router.get('/print/tree', session, verified, asyncRoute(async (req, res) => {
    sendPrintHtml(res, await service.printTree({ userId: req.auth.user.id, folderPath: typeof req.query.path === 'string' ? req.query.path : '', sessionKey: sessionKeyOf(req), appearance: req.query.appearance }));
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
      if (!zip) { res.status(204).end(); return; }
      res.set('Content-Type', 'application/zip');
      res.set('X-Bundle-Name', encodeURIComponent(zip.zipName));
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(zip.buffer);
      return;
    }
    sendPrintHtml(res, await service.printTree({ userId: req.auth.user.id, folderPath: req.body.path || '', ids: req.body.ids || null, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/backup/export', session, verified, asyncRoute(async (req, res) => {
    const folderPath = typeof req.query.folder === 'string' ? req.query.folder : '';
    const stamp = new Date().toISOString().slice(0, 10);
    const slug = folderPath ? folderPath.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'folder' : '';
    const fileName = slug ? `monos-folder-${slug}-${stamp}.zip` : `monos-cloud-${stamp}.zip`;
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="${fileName}"`);
    res.set('X-Content-Type-Options', 'nosniff');
    await streamZipToWritable(service.exportArchiveEntries({ userId: req.auth.user.id, folderPath }), res);
  }));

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
