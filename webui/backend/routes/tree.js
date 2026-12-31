import { getTree, getTreeChildren } from '../note-service.js';

export function registerTreeRoutes(app) {
  app.get('/api/tree/children', (req, res) => {
    const limit = req.query.limit === undefined ? 200 : Number(req.query.limit);
    const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
    res.json(getTreeChildren(req.query.path || 'notes', { limit, offset, cursor: req.query.cursor }));
  });

  app.get('/api/tree', (_req, res) => {
    res.json(getTree());
  });
}
