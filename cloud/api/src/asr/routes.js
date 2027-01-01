import { Readable } from 'node:stream';
import express from 'express';
import { CloudError } from '../errors.js';
import { requireSession, requireVerified } from '../auth/middleware.js';
import { asyncRoute } from '../http/route-helpers.js';
import { getAsrModelSpec } from './catalog.js';

function isEtagMatch(ifNoneMatchHeader, etag) {
  if (!ifNoneMatchHeader || !etag) return false;
  return String(ifNoneMatchHeader)
    .split(',')
    .map((part) => part.trim().replace(/^W\//i, ''))
    .some((tag) => tag === '*' || tag === etag);
}

function toNodeStream(body) {
  if (!body) return null;
  if (typeof body.pipe === 'function') return body;
  if (typeof body.getReader === 'function' && typeof Readable.fromWeb === 'function') {
    return Readable.fromWeb(body);
  }
  return Readable.from(body);
}

export function createAsrRouter({ asrService = null, repo, clock = () => Date.now() } = {}) {
  const router = express.Router();
  const session = requireSession(repo, { clock });
  const verified = requireVerified();

  function requireService() {
    if (!asrService) {
      throw new CloudError(503, 'asr_models_unavailable', 'Speech models storage is not configured');
    }
    return asrService;
  }

  router.get(
    '/models',
    session,
    verified,
    asyncRoute(async (req, res) => {
      const service = requireService();
      const status = await service.getStatus();
      res.set('Cache-Control', 'no-store');
      res.json(status);
    }),
  );

  router.get(
    '/models/:name',
    session,
    verified,
    asyncRoute(async (req, res) => {
      const service = requireService();
      const spec = getAsrModelSpec(req.params.name);
      if (!spec) {
        throw new CloudError(404, 'asr_model_not_found', 'Model file not found');
      }
      const etag = `"${spec.sha256}"`;
      if (isEtagMatch(req.headers['if-none-match'], etag)) {
        res.set('ETag', etag);
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        res.status(304).end();
        return;
      }
      if (req.method === 'HEAD') {
        const meta = await service.headModel(spec.name);
        res.set('Content-Type', meta.contentType);
        res.set('Content-Length', String(meta.size));
        res.set('ETag', etag);
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        res.set('X-ASR-Model-Source', meta.source);
        res.status(200).end();
        return;
      }
      const model = await service.getModel(spec.name);
      const nodeStream = toNodeStream(model.stream);
      res.set('Content-Type', model.contentType);
      res.set('Content-Length', String(model.size));
      res.set('ETag', etag);
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
      res.set('X-ASR-Model-Source', model.source);
      const cleanup = () => {
        if (nodeStream && typeof nodeStream.destroy === 'function' && !nodeStream.destroyed) {
          nodeStream.destroy();
        }
      };
      res.on('close', cleanup);
      nodeStream.on('error', () => {
        cleanup();
        if (!res.headersSent) {
          res.status(502).json({ detail: 'Failed to stream model file', code: 'asr_stream_failed' });
        } else {
          res.destroy();
        }
      });
      nodeStream.pipe(res);
    }),
  );

  return router;
}
