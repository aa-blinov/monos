import { CloudError } from '../errors.js';
import { streamAttachmentUpload } from '../vault/upload-stream.js';
import { attachmentMimeForPath, isRenderableAttachment } from '../../../../shared/attachment-types.js';

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SVG_SANDBOX_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
export const MAX_ATTACHMENT_BYTES_LIMIT = 50 * 1024 * 1024;

export function asyncRoute(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (err) {
      next(err);
    }
  };
}

export function sessionKeyOf(req) {
  return String(req.auth?.session?.tokenHash || req.auth?.session?.id || req.auth?.user?.id || '');
}

export function validateUuid(req, _res, next) {
  if (typeof req.params.id !== 'string' || !UUID_PATTERN.test(req.params.id)) {
    next(new CloudError(404, 'not_found', 'Note not found'));
    return;
  }
  next();
}

export function validateBody(schema, errorFactory = () => new CloudError(400, 'invalid_request', 'Invalid request body')) {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      // Zod issue messages can contain submitted values. Never forward them.
      next(errorFactory());
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function createFixedWindowRateLimiter({ max, windowMs = 60_000, maxKeys = 2000, sweepAt = 500 }) {
  const buckets = new Map();
  return function allow(key, now = Date.now()) {
    if (buckets.size > sweepAt) {
      for (const [k, v] of buckets.entries()) {
        if (now > v.resetAt) buckets.delete(k);
      }
      if (buckets.size > maxKeys) buckets.clear();
    }
    const bucket = buckets.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + windowMs;
    }
    bucket.count += 1;
    buckets.set(key, bucket);
    return bucket.count <= max;
  };
}

export function withAttachmentUpload(tmpDir, handler, maxBytes = MAX_ATTACHMENT_BYTES_LIMIT) {
  return asyncRoute(async (req, res) => {
    const upload = await streamAttachmentUpload(req, {
      maxBytes,
      tmpDir: tmpDir || '',
    });
    try {
      await handler(req, res, upload);
    } finally {
      await upload.cleanup();
    }
  });
}

export function setSafeAttachmentHeaders(res, name, { mime = '', cacheControl = 'private, max-age=300', inline = true } = {}) {
  const resolvedName = String(name || '');
  res.set('Content-Type', mime || attachmentMimeForPath(resolvedName));
  res.set('Cache-Control', cacheControl);
  res.set('X-Content-Type-Options', 'nosniff');
  if (resolvedName.toLowerCase().endsWith('.svg')) {
    res.set('Content-Security-Policy', SVG_SANDBOX_CSP);
  }
  if (!inline || !isRenderableAttachment(resolvedName)) {
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(resolvedName)}`);
  }
}

export function parseByteRange(rangeHeader, size) {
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
}

export function mountCommentRoutes(router, {
  basePath,
  service,
  session,
  verified,
  origin,
  extraMiddleware = [],
  createSchema,
  updateSchema,
  targetOf,
}) {
  router.get(basePath, session, verified, ...extraMiddleware, asyncRoute(async (req, res) => {
    res.json(await service.listComments({ userId: req.auth.user.id, ...targetOf(req) }));
  }));

  router.post(basePath, session, verified, origin, ...extraMiddleware, validateBody(createSchema), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createComment({
      userId: req.auth.user.id,
      authorEmail: req.auth.user.email,
      ...targetOf(req),
      body: req.body.body,
      quote: req.body.quote || '',
      parentId: req.body.parentId || null,
    }));
  }));

  router.patch(`${basePath}/:commentId`, session, verified, origin, ...extraMiddleware, validateBody(updateSchema), asyncRoute(async (req, res) => {
    res.json(await service.updateComment({
      userId: req.auth.user.id,
      actorEmail: req.auth.user.email,
      ...targetOf(req),
      commentId: req.params.commentId,
      body: req.body.body,
      resolved: req.body.resolved,
    }));
  }));

  router.delete(`${basePath}/:commentId`, session, verified, origin, ...extraMiddleware, asyncRoute(async (req, res) => {
    res.json(await service.deleteComment({
      userId: req.auth.user.id,
      ...targetOf(req),
      commentId: req.params.commentId,
    }));
  }));
}
