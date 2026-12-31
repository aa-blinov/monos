import { z } from 'zod';
import { CloudError } from '../errors.js';
import { MAX_ATTACHMENT_BYTES } from './service.js';
import { isValidPushEndpoint } from './web-push.js';
import {
  asyncRoute,
  mountCommentRoutes,
  sessionKeyOf,
  setSafeAttachmentHeaders,
  validateBody,
  validateUuid,
  withAttachmentUpload,
} from '../http/route-helpers.js';

const toggleTaskBody = z.object({ lineIndex: z.number().int().min(0).optional(), checked: z.boolean().optional(), todoCompleted: z.boolean().optional() });
const pushSubBody = z.object({ endpoint: z.string().url(), keys: z.object({ p256dh: z.string().min(10), auth: z.string().min(8) }) });
const pushDeleteBody = z.object({ endpoint: z.string().url() });
const shareNoteBody = z.object({ expiresInDays: z.number().positive().max(3650).nullable().optional(), password: z.string().max(128).nullable().optional(), lang: z.enum(['ru', 'en']).optional() });
const sharePermissionSchema = z.enum(['read', 'comment', 'write']);
const sharePermissionUpdateBody = z.object({ permission: sharePermissionSchema }).strict();
const folderShareBody = z.object({ folderPath: z.string().min(1).max(300), email: z.string().email(), permission: sharePermissionSchema.optional() });
const noteCollaboratorBody = z.object({ email: z.string().email(), permission: sharePermissionSchema.optional() });
const sharedNoteUpdateBody = z.object({ content: z.string(), baseVersion: z.string().min(1) });
const sharedNoteCreateBody = z.object({ title: z.string().min(1).max(200), content: z.string().optional() });
const commentCreateBody = z.object({ body: z.string().min(1).max(4000), quote: z.string().max(500).optional(), parentId: z.string().nullable().optional() });
const commentUpdateBody = z.object({ body: z.string().min(1).max(4000).optional(), resolved: z.boolean().optional() });
const publicFolderShareBody = z.object({
  folderPath: z.string().min(1).max(300),
  title: z.string().max(120).optional(),
  password: z.string().max(128).nullable().optional(),
  expiresInDays: z.number().positive().max(3650).nullable().optional(),
  allowCopy: z.boolean().optional(),
  lang: z.enum(['ru', 'en']).optional(),
  customDomain: z.string().max(255).nullable().optional(),
});
const duplicateShareBody = z.object({
  kind: z.enum(['note', 'folder']),
  token: z.string().min(16).max(200),
  password: z.string().max(128).optional(),
  targetFolder: z.string().max(300).optional(),
});

export function registerShareAndCollabRoutes(router, { service, session, verified, origin }) {
  // --- Tasks, To-Do & Web Push ---
  router.get('/tasks', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.getTasks({ userId: req.auth.user.id, sessionKey: sessionKeyOf(req) }));
  }));

  router.post('/notes/:id/toggle-task', session, verified, origin, validateUuid, validateBody(toggleTaskBody), asyncRoute(async (req, res) => {
    res.json(await service.toggleTask({
      userId: req.auth.user.id,
      noteId: req.params.id,
      lineIndex: req.body.lineIndex,
      checked: req.body.checked,
      todoCompleted: req.body.todoCompleted,
      sessionKey: sessionKeyOf(req),
    }));
  }));

  router.get('/push/vapid-public-key', session, verified, asyncRoute(async (_req, res) => {
    res.json(await service.getVapidPublicKey());
  }));

  router.post('/push/subscribe', session, verified, origin, validateBody(pushSubBody), asyncRoute(async (req, res) => {
    if (!isValidPushEndpoint(req.body.endpoint)) throw new CloudError(400, 'invalid_endpoint', 'Push endpoint must be a public HTTPS URL');
    const sub = await service.subscribePush({ userId: req.auth.user.id, subscription: req.body, userAgent: String(req.get('user-agent') || '').slice(0, 200) || null });
    res.status(201).json({ id: sub.id, endpoint: sub.endpoint });
  }));

  router.delete('/push/subscribe', session, verified, origin, validateBody(pushDeleteBody), asyncRoute(async (req, res) => {
    res.json(await service.unsubscribePush({ userId: req.auth.user.id, endpoint: req.body.endpoint }));
  }));

  router.post('/push/test', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.sendTestPush({ userId: req.auth.user.id }));
  }));

  // --- Public Note Shares ---
  router.get('/notes/:id/share', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.getNoteShare({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.post('/notes/:id/share', session, verified, origin, validateUuid, validateBody(shareNoteBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createNoteShare({
      userId: req.auth.user.id,
      noteId: req.params.id,
      expiresInDays: req.body.expiresInDays ?? null,
      password: req.body.password || null,
      lang: req.body.lang || 'ru',
    }));
  }));

  router.delete('/notes/:id/share', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.deleteNoteShare({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  // --- Shared Individual Notes Between Users ---
  router.get('/notes/:id/collaborators', session, verified, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.listNoteCollaborators({ userId: req.auth.user.id, noteId: req.params.id }));
  }));

  router.post('/notes/:id/collaborators', session, verified, origin, validateUuid, validateBody(noteCollaboratorBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createNoteCollaborator({
      userId: req.auth.user.id,
      ownerEmail: req.auth.user.email,
      noteId: req.params.id,
      email: req.body.email,
      permission: req.body.permission || 'read',
    }));
  }));

  router.patch('/notes/:id/collaborators/:shareId', session, verified, origin, validateUuid, validateBody(sharePermissionUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateNoteCollaborator({ userId: req.auth.user.id, noteId: req.params.id, shareId: req.params.shareId, permission: req.body.permission }));
  }));

  router.delete('/notes/:id/collaborators/:shareId', session, verified, origin, validateUuid, asyncRoute(async (req, res) => {
    res.json(await service.deleteNoteCollaborator({ userId: req.auth.user.id, noteId: req.params.id, shareId: req.params.shareId }));
  }));

  router.get('/shares/notes', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listNoteUserShares({ userId: req.auth.user.id }));
  }));

  router.delete('/shares/notes/:shareId', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.deleteNoteUserShare({ userId: req.auth.user.id, shareId: req.params.shareId }));
  }));

  router.get('/shared-notes/:shareId', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.readSharedNote({ userId: req.auth.user.id, noteShareId: req.params.shareId }));
  }));

  router.put('/shared-notes/:shareId', session, verified, origin, validateBody(sharedNoteUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateSharedNote({ userId: req.auth.user.id, noteShareId: req.params.shareId, content: req.body.content, baseVersion: req.body.baseVersion }));
  }));

  router.get('/shared-notes/:shareId/attachments/raw', session, verified, asyncRoute(async (req, res) => {
    const attachmentPath = typeof req.query.path === 'string' ? req.query.path : '';
    const { item, data } = await service.getSharedNoteAttachmentBlob({ userId: req.auth.user.id, noteShareId: req.params.shareId, attachmentPath });
    setSafeAttachmentHeaders(res, item.name, { cacheControl: 'private, max-age=300' });
    res.send(data);
  }));

  router.post('/shared-notes/:shareId/attachments', session, verified, origin, withAttachmentUpload(service.uploadTempDir, async (req, res, upload) => {
    const result = await service.uploadSharedNoteAttachment({
      userId: req.auth.user.id,
      noteShareId: req.params.shareId,
      name: upload.name,
      tempPath: upload.tempPath,
      size: upload.size,
      sha256: upload.sha256,
    });
    res.status(201).json(result);
  }, MAX_ATTACHMENT_BYTES));

  // --- Shared Folders Between Users ---
  router.get('/shares/folders', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listFolderShares({ userId: req.auth.user.id }));
  }));

  router.post('/shares/folders', session, verified, origin, validateBody(folderShareBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createFolderShare({
      userId: req.auth.user.id,
      ownerEmail: req.auth.user.email,
      folderPath: req.body.folderPath,
      email: req.body.email,
      permission: req.body.permission || 'read',
    }));
  }));

  router.patch('/shares/folders/:id', session, verified, origin, validateBody(sharePermissionUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateFolderShare({ userId: req.auth.user.id, shareId: req.params.id, permission: req.body.permission }));
  }));

  router.delete('/shares/folders/:id', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.deleteFolderShare({ userId: req.auth.user.id, shareId: req.params.id }));
  }));

  router.get('/shared/:shareId/notes', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listSharedFolderNotes({ userId: req.auth.user.id, shareId: req.params.shareId }));
  }));

  router.get('/shared/:shareId/notes/:noteId', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.readSharedFolderNote({ userId: req.auth.user.id, shareId: req.params.shareId, noteId: req.params.noteId }));
  }));

  router.put('/shared/:shareId/notes/:noteId', session, verified, origin, validateBody(sharedNoteUpdateBody), asyncRoute(async (req, res) => {
    res.json(await service.updateSharedFolderNote({
      userId: req.auth.user.id,
      shareId: req.params.shareId,
      noteId: req.params.noteId,
      content: req.body.content,
      baseVersion: req.body.baseVersion,
    }));
  }));

  router.post('/shared/:shareId/notes', session, verified, origin, validateBody(sharedNoteCreateBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createSharedFolderNote({ userId: req.auth.user.id, shareId: req.params.shareId, title: req.body.title, content: req.body.content || '' }));
  }));

  router.get('/shared/:shareId/attachments/raw', session, verified, asyncRoute(async (req, res) => {
    const attachmentPath = typeof req.query.path === 'string' ? req.query.path : '';
    const { item, data } = await service.getSharedFolderAttachmentBlob({ userId: req.auth.user.id, shareId: req.params.shareId, attachmentPath });
    setSafeAttachmentHeaders(res, item.name, { cacheControl: 'private, max-age=300' });
    res.send(data);
  }));

  router.post('/shared/:shareId/attachments', session, verified, origin, withAttachmentUpload(service.uploadTempDir, async (req, res, upload) => {
    const result = await service.uploadSharedFolderAttachment({
      userId: req.auth.user.id,
      shareId: req.params.shareId,
      noteId: typeof req.query.noteId === 'string' ? req.query.noteId : undefined,
      name: upload.name,
      tempPath: upload.tempPath,
      size: upload.size,
      sha256: upload.sha256,
    });
    res.status(201).json(result);
  }, MAX_ATTACHMENT_BYTES));

  // --- Threaded Comments (mounted via shared helper across all 3 scopes) ---
  const commentCfg = { service, session, verified, origin, createSchema: commentCreateBody, updateSchema: commentUpdateBody };
  mountCommentRoutes(router, { ...commentCfg, basePath: '/shared-notes/:shareId/comments', targetOf: (req) => ({ noteShareId: req.params.shareId }) });
  mountCommentRoutes(router, { ...commentCfg, basePath: '/notes/:id/comments', extraMiddleware: [validateUuid], targetOf: (req) => ({ noteId: req.params.id }) });
  mountCommentRoutes(router, { ...commentCfg, basePath: '/shared/:shareId/notes/:noteId/comments', targetOf: (req) => ({ noteId: req.params.noteId, shareId: req.params.shareId }) });

  // --- Notifications (Inbox) ---
  router.get('/notifications', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listNotifications({ userId: req.auth.user.id, unreadOnly: req.query.unread === '1' || req.query.unread === 'true', limit: Number(req.query.limit) || 50 }));
  }));

  router.post('/notifications/read-all', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.markAllNotificationsRead({ userId: req.auth.user.id }));
  }));

  router.post('/notifications/:id/read', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.markNotificationRead({ userId: req.auth.user.id, notificationId: req.params.id }));
  }));

  // --- Public Folder Mini-Sites & Duplicate ---
  router.get('/shares/public-folders', session, verified, asyncRoute(async (req, res) => {
    res.json(await service.listPublicFolderShares({ userId: req.auth.user.id }));
  }));

  router.post('/shares/public-folders', session, verified, origin, validateBody(publicFolderShareBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.createPublicFolderShare({
      userId: req.auth.user.id,
      folderPath: req.body.folderPath,
      title: req.body.title || '',
      password: req.body.password || null,
      expiresInDays: req.body.expiresInDays ?? null,
      allowCopy: req.body.allowCopy !== false,
      lang: req.body.lang || 'ru',
      customDomain: req.body.customDomain ?? null,
    }));
  }));

  router.delete('/shares/public-folders', session, verified, origin, asyncRoute(async (req, res) => {
    res.json(await service.deletePublicFolderShare({ userId: req.auth.user.id, folderPath: typeof req.query.path === 'string' ? req.query.path : '' }));
  }));

  router.post('/shares/duplicate', session, verified, origin, validateBody(duplicateShareBody), asyncRoute(async (req, res) => {
    res.status(201).json(await service.duplicatePublicShare({
      userId: req.auth.user.id,
      kind: req.body.kind,
      token: req.body.token,
      password: req.body.password || '',
      targetFolder: req.body.targetFolder || '',
    }));
  }));
}
