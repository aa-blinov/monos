import { registerNotesRoutes } from './routes-notes.js';
import { registerTreeRoutes } from './routes-tree.js';
import { registerAttachmentRoutes } from './routes-attachments.js';
import { registerShareAndCollabRoutes } from './routes-shares.js';
import { registerTransferRoutes } from './routes-transfer.js';

export function registerParityVaultRoutes(router, deps) {
  registerNotesRoutes(router, deps);
  registerTreeRoutes(router, deps);
  registerAttachmentRoutes(router, deps);
  registerShareAndCollabRoutes(router, deps);
  registerTransferRoutes(router, deps);
}
