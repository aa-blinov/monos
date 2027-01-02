import { z } from 'zod';
import { asyncRoute, sessionKeyOf, validateBody, validateUuid } from '../http/route-helpers.js';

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
const bulkTagBody = z.object({ ids: z.array(z.string()).optional(), paths: z.array(z.string()).optional(), tag: z.string(), remove: z.boolean().optional() });
const bulkActionBody = z.object({
  ids: z.array(z.string()).min(1).max(200),
  action: z.enum(['move', 'delete', 'color']),
  targetFolder: z.string().optional(),
  color: z.string().nullable().optional(),
  permanent: z.boolean().optional(),
});
const e2eeKeyringBody = z.object({
  version: z.number().int().min(1).max(10).optional(),
  wrappedByPassphrase: z.record(z.string(), z.unknown()),
  wrappedByRecovery: z.record(z.string(), z.unknown()),
  recoveryHint: z.string().max(120).optional(),
});
const passphraseBody = z.object({ passphrase: z.string() });
const linkMentionBody = z.object({ targetId: z.string().optional(), target: z.string().optional() });
const e2eeReplaceBody = z.object({ content: z.string(), baseVersion: z.string().min(1) });

export function registerNotesRoutes(router, { service, session, verified, origin, eventBus = null }) {
  router.get('/events', session, verified, (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    res.write(': connected\n\n');
    const keepAlive = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 25_000);
    keepAlive.unref?.();
    const finish = () => { clearInterval(keepAlive); unsubscribe(); if (!res.writableEnded) res.end(); };
    const unsubscribe = eventBus
      ? eventBus.subscribe(req.auth.user.id, (event) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`); }, finish)
      : () => {};
    req.on('close', () => { clearInterval(keepAlive); unsubscribe(); });
  });

  router.get('/notes/count', session, verified, asyncRoute(async (req, res) => {
    const tag = typeof req.query.tag === 'string' ? req.query.tag : '';
    const favorite = req.query.favorite === '1' || req.query.favorite === 'true';
    res.json({ total: await service.countNotes({ userId: req.auth.user.id, tag, favorite, sessionKey: sessionKeyOf(req) }) });
  }));

  router.get('/notes/suggest', session, verified, asyncRoute(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : (typeof req.query.query === 'string' ? req.query.query : '');
    const limit = req.query.limit ? Number(req.query.limit) : 15;
    const exclude = typeof req.query.exclude === 'string' ? req.query.exclude : '';
    res.json(await service.suggest({ userId: req.auth.user.id, query: q, limit, exclude, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/notes/resolve-link', session, verified, asyncRoute(async (req, res) => {
    const name = typeof req.query.name === 'string' ? req.query.name : '';
    const match = await service.resolveLink({ userId: req.auth.user.id, name, sessionKey: sessionKeyOf(req) });
    res.json({ found: Boolean(match), ...(match || {}) });
  }));

  router.get('/notes/broken-links', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getBrokenLinks({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/notes/maintenance', session, verified, asyncRoute(async (req, res) => {
    const staleDays = req.query.staleDays === undefined ? 180 : Number(req.query.staleDays);
    res.json(await service.getMaintenance({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req), staleDays }));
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

  router.post('/notes/bulk-action', session, verified, origin, validateBody(bulkActionBody), asyncRoute(async (req, res) => {
    res.json(await service.bulkAction({
      userId: req.auth.user.id,
      ids: req.body.ids,
      action: req.body.action,
      targetFolder: req.body.targetFolder || '',
      color: req.body.color ?? null,
      permanent: Boolean(req.body.permanent),
      sessionKey: sessionKeyOf(req),
    }));
  }));

  router.get('/e2ee/keyring', session, verified, asyncRoute(async (req, res) => {
    res.json({ keyring: await service.getE2eeKeyring({ userId: req.auth.user.id }) });
  }));

  router.put('/e2ee/keyring', session, verified, origin, validateBody(e2eeKeyringBody), asyncRoute(async (req, res) => {
    res.json({
      keyring: await service.setE2eeKeyring({
        userId: req.auth.user.id,
        version: req.body.version || 1,
        wrappedByPassphrase: req.body.wrappedByPassphrase,
        wrappedByRecovery: req.body.wrappedByRecovery,
        recoveryHint: req.body.recoveryHint || '',
      }),
    });
  }));

  router.put('/notes/:id/metadata', session, verified, origin, validateUuid, validateBody(metadataBody), asyncRoute(async (req, res) => {
    const patch = { ...req.body, baseVersion: req.body.baseVersion || req.body.base_version };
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
    res.json(await service.renameNote({ userId: req.auth.user.id, noteId: req.params.id, newName: req.body.newName ?? req.body.new_name ?? '', sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/move', session, verified, origin, validateUuid, validateBody(moveBody), asyncRoute(async (req, res) => {
    res.json(await service.moveNote({ userId: req.auth.user.id, noteId: req.params.id, targetFolder: req.body.targetFolder ?? req.body.target ?? '', sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/duplicate', session, verified, origin, validateUuid, validateBody(duplicateBody), asyncRoute(async (req, res) => {
    const note = await service.duplicateNote({ userId: req.auth.user.id, noteId: req.params.id, suffix: req.body?.suffix || 'copy', sessionKey: sessionKeyOf(req) });
    res.status(201).json({ note, id: note.id, path: `notes/${note.path}` });
  }));

  router.delete('/notes/:id', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    const permanent = req.query.permanent === '1' || req.query.permanent === 'true';
    res.json(await service.deleteNote({ userId: req.auth.user.id, noteId: req.params.id, permanent, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/notes/:id/backlinks', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getBacklinks({ userId: req.auth.user.id, noteId: req.params.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/notes/:id/unlinked-mentions', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getUnlinkedMentions({ userId: req.auth.user.id, noteId: req.params.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/link-mention', session, verified, origin, validateUuid, validateBody(linkMentionBody), asyncRoute(async (req, res) => {
    res.json(await service.linkMention({ userId: req.auth.user.id, sourceId: req.params.id, targetId: req.body.targetId, targetName: req.body.target, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/notes/:id/neighbors', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getNeighbors({ userId: req.auth.user.id, noteId: req.params.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/graph', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getGraph({ userId: req.auth.user.id, includeOrphans: req.query.orphans !== '0' && req.query.orphans !== 'false', sessionKey: sessionKeyOf(req) }));
  }));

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

  router.get('/notes/:id/history', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.listHistory({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.get('/notes/:id/history/:version', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getHistoryRevision({ userId: req.auth.user.id, noteId: req.params.id, version: req.params.version, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/history/:version/restore', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json({ note: await service.restoreHistoryRevision({ userId: req.auth.user.id, noteId: req.params.id, version: req.params.version, sessionKey: sessionKeyOf(req) }) });
  }));

  router.put('/notes/:id/e2ee-content', session, verified, origin, validateUuid, validateBody(e2eeReplaceBody), asyncRoute(async (req, res) => {
    res.json({ note: await service.replaceE2eeNote({ userId: req.auth.user.id, noteId: req.params.id, content: req.body.content, baseVersion: req.body.baseVersion }) });
  }));

  router.get('/trash', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listTrash({ userId: req.auth.user.id, limit: req.query.limit ? Number(req.query.limit) : 200 }));
  }));

  router.post('/trash/:id/restore', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.restoreTrash({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.delete('/trash/:id', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.deleteNote({ userId: req.auth.user.id, noteId: req.params.id, permanent: true, sessionKey: sessionKeyOf(req) }));
  }));
}
