import { getTree, getTreeChildren } from '../note-service.js';
import { sendError } from './helpers.js';

export function registerTreeRoutes(app) {
  app.get('/api/tree/children', (req, res) => {
    try {
      const limit = req.query.limit === undefined ? 200 : Number(req.query.limit);
      const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
      res.json(getTreeChildren(req.query.path || 'notes', { limit, offset, cursor: req.query.cursor }));
    } catch (error) {
      console.error('/api/tree/children error:', error);
      sendError(res, error);
    }
  });

  app.get('/api/tree', (req, res) => {
    try {
      res.json(getTree());
    } catch (error) {
      console.error('/api/tree error:', error);
      sendError(res, error);
    }
  });
}
