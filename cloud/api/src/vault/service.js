import { attachmentKind, attachmentMimeForPath, isRenderableAttachment } from '../../../../shared/attachment-types.js';
import { collectTags, extractCustomProperties } from './frontmatter-ops.js';
import { displayPathOf } from './path.js';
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

  async function getBootstrap({ userId, sessionKey = '', capabilities = CLOUD_PARITY_CAPABILITIES }) {
    const { repo, ensureVaultId, loadNotesForQuery } = ctx;
    const vaultId = await ensureVaultId(userId);
    const kvPromise = typeof repo.getVaultKvBatch === 'function'
      ? repo.getVaultKvBatch({ vaultId, keys: ['preferences', 'templates', 'savedSearches'] })
      : Promise.all([
          repo.getPreferences?.({ vaultId }),
          repo.getTemplates?.({ vaultId }),
          repo.getSavedSearches?.({ vaultId }),
        ]).then(([preferences, templates, savedSearches]) => ({ preferences, templates, savedSearches }));
    const [
      allNotes,
      folderList,
      configs,
      kv,
      unreadNotifications,
      folderShares,
      noteShares,
      publicFolders,
    ] = await Promise.all([
      loadNotesForQuery(vaultId, sessionKey),
      repo.listFolders({ vaultId }),
      repo.getFolderConfigs({ vaultId }),
      kvPromise,
      typeof repo.countUnreadNotifications === 'function' ? repo.countUnreadNotifications(userId) : 0,
      collabSharing.listFolderShares({ userId }),
      collabSharing.listNoteUserShares({ userId }),
      collabSharing.listPublicFolderShares({ userId }),
    ]);

    const unlocked = allNotes.filter((n) => !n.locked || n.unlocked);
    const tree = treeQuery.buildTreeFromLoaded(allNotes, folderList, configs);
    const directories = ['notes', ...folderList.map((f) => displayPathOf(f))];
    const tags = collectTags(unlocked);
    const hasProperties = unlocked.some((n) => (n.indexed ? Array.isArray(n.props) && n.props.length > 0 : extractCustomProperties(n.content).length > 0));
    const preferences = kv?.preferences && typeof kv.preferences === 'object' ? kv.preferences : {};
    const rawTemplates = kv?.templates && typeof kv.templates === 'object' ? kv.templates : {};
    const templates = {
      customTemplates: Array.isArray(rawTemplates.customTemplates) ? rawTemplates.customTemplates : [],
      hiddenLibraryTemplateIds: Array.isArray(rawTemplates.hiddenLibraryTemplateIds) ? rawTemplates.hiddenLibraryTemplateIds : [],
    };
    const savedSearches = Array.isArray(kv?.savedSearches) ? kv.savedSearches : [];

    return {
      vault: { id: vaultId },
      capabilities: [...capabilities],
      preferences,
      templates,
      savedSearches,
      tags,
      hasProperties,
      unreadNotifications: Number(unreadNotifications || 0),
      directories,
      tree,
      shares: {
        folders: folderShares || { incoming: [], outgoing: [] },
        notes: noteShares || { incoming: [], outgoing: [] },
        publicFolders: publicFolders || { shares: [] },
      },
    };
  }

  return {
    uploadTempDir: ctx.uploadTempDir,
    stopBackgroundJobs: ctx.stopBackgroundJobs,
    getBootstrap,
    ...notes,
    ...treeQuery,
    ...attachments,
    ...collabSharing,
  };
}
