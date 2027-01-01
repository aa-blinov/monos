import { z } from 'zod';
import { asyncRoute, sessionKeyOf, validateBody } from '../http/route-helpers.js';

const folderBody = z.object({ path: z.string() });
const folderRenameBody = z.object({ path: z.string(), newName: z.string() });
const folderMoveBody = z.object({ source: z.string(), target: z.string() });
const folderIconBody = z.object({ path: z.string().optional(), icon: z.string().max(32).nullable().optional(), color: z.string().max(32).nullable().optional() });
const searchBody = z.object({
  query: z.string().optional(),
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
  mode: z.enum(['exact', 'hybrid', 'semantic']).optional(),
});
const tagRenameBody = z.object({ from: z.string(), to: z.string() });
const tagDeleteBody = z.object({ tag: z.string() });

export function registerTreeRoutes(router, { service, session, verified, origin }) {
  router.get('/tree', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getTree({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.get('/tree/children', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getTreeChildren({
      userId: req.auth.user.id,
      requestPath: typeof req.query.path === 'string' ? req.query.path : 'notes',
      limit: req.query.limit === undefined ? 200 : Number(req.query.limit),
      offset: req.query.offset === undefined ? 0 : Number(req.query.offset),
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      sessionKey: sessionKeyOf(req),
    }));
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
    res.json(await service.deleteFolder({ userId: req.auth.user.id, folderPath: typeof req.query.path === 'string' ? req.query.path : '' }));
  }));

  router.post('/folders/icon', session, verified, origin, validateBody(folderIconBody), asyncRoute(async (req, res) => {
    const itemPath = req.body.path || (typeof req.query.path === 'string' ? req.query.path : '');
    res.json(await service.setFolderIcon({ userId: req.auth.user.id, itemPath, icon: req.body.icon, color: req.body.color }));
  }));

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
      mode: req.body.mode || 'hybrid',
      sessionKey: sessionKeyOf(req),
    }));
  }));

  router.get('/templates', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getTemplates({ userId: req.auth.user.id }));
  }));

  router.put('/templates', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.setTemplates({
      userId: req.auth.user.id,
      data: {
        customTemplates: Array.isArray(req.body?.customTemplates) ? req.body.customTemplates : [],
        hiddenLibraryTemplateIds: Array.isArray(req.body?.hiddenLibraryTemplateIds) ? req.body.hiddenLibraryTemplateIds : [],
      },
    }));
  }));

  router.get('/saved-searches', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getSavedSearches({ userId: req.auth.user.id }));
  }));

  router.put('/saved-searches', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.setSavedSearches({ userId: req.auth.user.id, data: Array.isArray(req.body) ? req.body : [] }));
  }));

  router.get('/preferences', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getPreferences({ userId: req.auth.user.id }));
  }));

  router.put('/preferences', session, verified, origin, asyncRoute(async (req, res) => {
    const data = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    res.json(await service.setPreferences({ userId: req.auth.user.id, data }));
  }));
}
