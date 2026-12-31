import { attachmentKind, attachmentMimeForPath, isRenderableAttachment } from '../../../../shared/attachment-types.js';
import { createVaultContext, MAX_ATTACHMENT_BYTES, NoteChangedError } from './services/vault-context.js';
import { createNotesService } from './services/notes-service.js';
import { createTreeQueryService } from './services/tree-query-service.js';
import { createAttachmentsTransferService } from './services/attachments-transfer-service.js';
import { createCollabSharingService } from './services/collab-sharing-service.js';

export const CLOUD_PARITY_CAPABILITIES = Object.freeze([
  'notes.list', 'notes.read', 'notes.create', 'notes.update', 'notes.delete', 'notes.rename', 'notes.move',
  'tree.read', 'search', 'links.resolve', 'tags.list', 'notes.properties', 'notes.color', 'notes.pins',
  'favorites', 'map', 'attachments', 'trash', 'templates', 'savedSearches', 'locks', 'history', 'export',
  'commandPalette', 'help',
]);

export { MAX_ATTACHMENT_BYTES, NoteChangedError, attachmentKind, attachmentMimeForPath, isRenderableAttachment };

export function createVaultService(options = {}) {
  const ctx = createVaultContext(options);
  const notes = createNotesService(ctx);
  const treeQuery = createTreeQueryService(ctx);
  const attachments = createAttachmentsTransferService(ctx);
  const collabSharing = createCollabSharingService(ctx, { notes, attachments });

  return {
    uploadTempDir: ctx.uploadTempDir,
    stopBackgroundJobs: ctx.stopBackgroundJobs,
    ...notes,
    ...treeQuery,
    ...attachments,
    ...collabSharing,
  };
}
