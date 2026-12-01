import { NOTES_DIR } from '../config.js';
import { getTree } from '../note-service.js';
import { sendError } from './helpers.js';

export function registerTreeRoutes(app) {
  /**
   * Where the notes actually live.
   *
   * The whole promise of the app is that the notes are ordinary files on the
   * user's disk, so the folder is shown in the interface rather than hidden
   * behind a menu. This is the user's own path on their own machine.
   */
  app.get('/api/info', (req, res) => {
    res.json({ notesDir: NOTES_DIR });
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
