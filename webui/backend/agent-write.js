import { ensureCheckpoint, recordOutsideChanges } from './agent-review.js';
import { broadcast } from './watcher.js';

/** The checkpoint must precede the first MCP write, never photograph the result as its baseline. */
export function prepareAgentWrite(agent) {
  if (!agent) return;
  try { ensureCheckpoint(); }
  catch (error) { console.error('Could not checkpoint before MCP write:', error); }
}

/** Ordinary REST saves stay ordinary; only external agent writes join the review checkpoint. */
export function announceMutation(notePaths, { agent = false } = {}) {
  const paths = [...new Set(notePaths.filter(Boolean))];
  if (!paths.length || !agent) return;
  try {
    if (recordOutsideChanges(paths)) broadcast({ type: 'agent-review' });
  } catch (error) {
    console.error('Could not record MCP changes for review:', error);
  }
  // The watcher ignores a file whose mtime already matches the index. An MCP write still needs to refresh open pages.
  broadcast({ type: 'files', paths });
}
