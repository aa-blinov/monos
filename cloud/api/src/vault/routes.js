import express from 'express';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import { requireOrigin, requireSession, requireVerified } from '../auth/middleware.js';
import { CLOUD_PARITY_CAPABILITIES, NoteChangedError } from './service.js';
import { registerParityVaultRoutes } from './routes-parity.js';
import { asyncRoute, sessionKeyOf, validateBody, validateUuid } from '../http/route-helpers.js';

// The personal-vault HTTP API, mounted at /api/cloud by createApp. Every route
// chains requireSession -> requireVerified; mutations (POST/PUT) then chain
// requireOrigin. The five-attempt auth limiter is deliberately NOT applied
// here: note autosaves are high-frequency and this slice is loopback-only.
//
// Base-version discipline: PUT carries the client's baseVersion and the service
// compare-and-swaps it. A stale base answers 409 note_changed with the current
// version — there is no automatic retry and no last-write-wins.

const DEFAULT_LIST_LIMIT = 36;
const MAX_LIST_LIMIT = 100;

// Strict bodies: structure only, unknown keys refused. The service remains the
// authority for path validity (invalid_path) and version freshness.
// Accepts either the canonical `{ path, content }` payload or the editor's
// `{ title, category, tags, content, openIfExists }` payload. Unknown keys fail closed.
const createNoteBody = z.union([
  z.object({
    path: z.string(),
    content: z.string(),
  }).strict(),
  z.object({
    title: z.string(),
    category: z.string().optional(),
    tags: z.array(z.string()).optional(),
    content: z.string().optional(),
    openIfExists: z.boolean().optional(),
  }).strict(),
]);
const updateNoteBody = z
  .object({
    content: z.string(),
    baseVersion: z.uuid(),
  })
  .strict();

function invalidRequestQuery() {
  return new CloudError(400, 'invalid_request', 'Invalid request query');
}

// Strict query parsing: only limit and offset, each a plain decimal integer
// when present (no signs, fractions, empties, repeats, or unknown keys).
// Defaults are limit=36, offset=0; limit is bounded to 1..100 so a page
// performs at most its bounded object reads.
function parseDecimalQueryValue(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

const ALLOWED_LIST_QUERY_KEYS = new Set(['limit', 'offset', 'sort', 'tag', 'favorite', 'folder', 'direct']);
const ALLOWED_SORTS = new Set(['recent', 'modified', 'opened', 'title', 'name', 'created']);

function validateListQuery(req, res, next) {
  const query = req.query ?? {};
  for (const key of Object.keys(query)) {
    if (!ALLOWED_LIST_QUERY_KEYS.has(key)) {
      next(invalidRequestQuery());
      return;
    }
  }
  let limit = DEFAULT_LIST_LIMIT;
  if (query.limit !== undefined) {
    const parsed = parseDecimalQueryValue(query.limit);
    if (parsed === null || parsed < 1 || parsed > MAX_LIST_LIMIT) {
      next(invalidRequestQuery());
      return;
    }
    limit = parsed;
  }
  let offset = 0;
  if (query.offset !== undefined) {
    const parsed = parseDecimalQueryValue(query.offset);
    if (parsed === null || parsed < 0) {
      next(invalidRequestQuery());
      return;
    }
    offset = parsed;
  }
  let sort = 'recent';
  if (query.sort !== undefined) {
    if (typeof query.sort !== 'string' || !ALLOWED_SORTS.has(query.sort)) {
      next(invalidRequestQuery());
      return;
    }
    sort = query.sort;
  }
  const tag = typeof query.tag === 'string' ? query.tag : '';
  const favorite = query.favorite === '1' || query.favorite === 'true';
  const folder = typeof query.folder === 'string' ? query.folder : '';
  const direct = query.direct === '1' || query.direct === 'true';
  req.listQuery = { limit, offset, sort, tag, favorite, folder, direct };
  next();
}

export function createVaultRouter({ service, repo, config, clock = () => Date.now(), eventBus = null, idempotency = null } = {}) {
  const router = express.Router();
  const session = requireSession(repo, { clock });
  const verified = requireVerified();
  const origin = requireOrigin(config);

  router.get(
    '/vault',
    session,
    verified,
    asyncRoute(async (req, res) => {
      const vault = await service.getVault({ userId: req.auth.user.id });
      res.json({
        vault: { id: vault.id },
        capabilities: [...CLOUD_PARITY_CAPABILITIES],
      });
    }),
  );

  router.get(
    '/bootstrap',
    session,
    verified,
    asyncRoute(async (req, res) => {
      const data = await service.getBootstrap({
        userId: req.auth.user.id,
        sessionKey: sessionKeyOf(req),
        capabilities: [...CLOUD_PARITY_CAPABILITIES],
      });
      res.json(data);
    }),
  );

  // Register parity routes BEFORE /notes/:id so static paths like
  // /notes/count, /notes/table, /notes/suggest, /notes/broken-links win.
  registerParityVaultRoutes(router, { service, session, verified, origin, eventBus });

  router.get(
    '/notes',
    session,
    verified,
    validateListQuery,
    asyncRoute(async (req, res) => {
      const { limit, offset, sort, tag, favorite, folder, direct } = req.listQuery;
      const { notes, total } = await service.listNotes({
        userId: req.auth.user.id,
        limit,
        offset,
        sort,
        tag,
        favorite,
        folder,
        direct,
        sessionKey: sessionKeyOf(req),
      });
      res.json({ notes, total, limit, offset, hasMore: offset + notes.length < total });
    }),
  );

  router.post(
    '/notes',
    session,
    verified,
    origin,
    validateBody(createNoteBody),
    ...(idempotency ? [idempotency] : []),
    asyncRoute(async (req, res) => {
      const { note, existed } = await service.createNoteWithStatus({
        userId: req.auth.user.id,
        ...req.body,
      });
      res.status(existed ? 200 : 201).json({ note });
    }),
  );

  router.get(
    '/notes/:id',
    session,
    verified,
    validateUuid,
    asyncRoute(async (req, res) => {
      const note = await service.readNote({
        userId: req.auth.user.id,
        noteId: req.params.id,
        sessionKey: sessionKeyOf(req),
      });
      const etag = `"n-${note.version || ''}-${note.updatedAt || ''}-${note.locked ? 1 : 0}-${note.unlocked ? 1 : 0}-${note.openCommentsCount || 0}-${note.favorite ? 1 : 0}-${note.color || ''}"`;
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('ETag', etag);
      const ifNoneMatch = String(req.get('if-none-match') || '').trim();
      if (ifNoneMatch && (ifNoneMatch === '*' || ifNoneMatch.split(',').map((s) => s.trim()).includes(etag))) {
        res.status(304).end();
        return;
      }
      res.json({ note });
    }),
  );

  router.put(
    '/notes/:id',
    session,
    verified,
    origin,
    validateUuid,
    validateBody(updateNoteBody),
    asyncRoute(async (req, res) => {
      const note = await service.updateNote({
        userId: req.auth.user.id,
        noteId: req.params.id,
        content: req.body.content,
        baseVersion: req.body.baseVersion,
        sessionKey: sessionKeyOf(req),
      });
      res.json({ note });
    }),
  );

  // The HTTP boundary maps a lost compare-and-swap onto the fixed 409 body
  // carrying the current version. Every other error forwards unchanged, so
  // Task 1 collision codes (vault_id_conflict, note_id_conflict) and CloudError
  // responses keep their exact status, code, and detail.
  router.use((err, req, res, next) => {
    if (err instanceof NoteChangedError) {
      res.status(409).json({
        detail: 'The note changed on the server',
        code: 'note_changed',
        currentVersion: err.currentVersion,
      });
      return;
    }
    next(err);
  });

  return router;
}
