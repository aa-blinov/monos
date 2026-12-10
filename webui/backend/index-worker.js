import { closeDb } from './database.js';
import { indexAllFiles, unreadableNotes } from './indexing.js';

if (!process.parentPort) {
  throw new Error('Monos index worker must run inside an Electron utilityProcess');
}

process.parentPort.on('message', (event) => {
  const { id, type } = event.data || {};
  if (type !== 'index-all') {
    process.parentPort.postMessage({ id, ok: false, error: 'Unknown index worker task' });
    return;
  }

  try {
    indexAllFiles();
    const result = { id, ok: true, unreadable: unreadableNotes() };
    closeDb();
    process.parentPort.postMessage(result);
  } catch (error) {
    try { closeDb(); } catch { /* the database may not have opened */ }
    process.parentPort.postMessage({ id, ok: false, error: error?.message || String(error) });
  }
});
