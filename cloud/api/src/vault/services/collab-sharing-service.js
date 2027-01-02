import path from 'node:path';
import { createHash } from 'node:crypto';
import { CloudError } from '../../errors.js';
import { dueStatus, parseFrontmatter, parseNoteExtras, upsertFrontmatter } from '../../../../../webui/frontend/src/lib/frontmatter.js';
import { nextRecurringDue, normalizeRepeat, repeatDayFor } from '../../../../../shared/recurrence.js';
import { displayPathOf, stripNotesPrefix, validateAttachmentPath, validatePortableFolderPath, validatePortableNotePath } from '../path.js';
import { presentNoteDetail, presentNoteSummary } from '../presenter.js';
import { extractAttachmentRefs } from '../links.js';
import { isLockedNote, sealWithSession } from '../lock.js';
import { createShareCredentials, verifySharePassword } from '../share.js';
import {
  formatPublicFolderShare,
  formatPublicNoteShare,
  lockedError,
  normalizeCustomDomain,
  normalizeSharePermission,
  noteFolderOf,
  noteNotFound,
  noteStemOf,
} from './vault-context.js';

function localDate(nowMs, timeZone) {
  try {
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC' }).format(nowMs).split('-').map(Number);
    return new Date(y, m - 1, d);
  } catch {
    return localDate(nowMs, 'UTC');
  }
}

function zonedToUtcMs(dueStr, timeZone) {
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(dueStr)) return new Date(dueStr).getTime();
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/.exec(dueStr);
  if (!m) return NaN;
  const utcGuess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4] !== undefined ? Number(m[4]) : 9, m[5] !== undefined ? Number(m[5]) : 0, 0);
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const parts = Object.fromEntries(dtf.formatToParts(new Date(utcGuess)).map((p) => [p.type, p.value]));
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour === '24' ? 0 : parts.hour), Number(parts.minute), Number(parts.second));
    return utcGuess - (asUtc - utcGuess);
  } catch {
    return utcGuess;
  }
}

export function createCollabSharingService(ctx, { notes, attachments }) {
  const {
    repo,
    authRepo,
    objects,
    generateId,
    reservedHostSet,
    hasIndex,
    onCommentsChanged,
    readNow,
    ensureVaultId,
    getOrCreateVapidKeys,
    publishChange,
    emitNotification,
    resolveParticipantRecipients,
    publishToNoteParticipants,
    deliverWebPushBatch,
    resolveVerifiedShareRecipient,
    ensureVaultIndexed,
    readRawContent,
    readReadableContent,
    loadAllReadableNotes,
    writeVersionedNote,
    resolveNoteAccess,
    isRunning,
    getNoteTitle,
  } = ctx;

  function makeExpiry(now, expiresInDays) {
    return Number.isFinite(expiresInDays) && expiresInDays > 0
      ? now + Math.round(expiresInDays * 24 * 60 * 60 * 1000)
      : null;
  }

  return {
    // --- Tasks, To-Do & Web Push ---
    async getTasks({ userId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      let all;
      if (hasIndex && typeof repo.listTaskCandidateNotes === 'function') {
        await ensureVaultIndexed(vaultId);
        const candidates = await repo.listTaskCandidateNotes({ vaultId });
        const activeLocks = sessionKey && typeof repo.listActiveLockSessionsForVault === 'function'
          ? (await repo.listActiveLockSessionsForVault({ sessionKey, vaultId })) || []
          : [];
        const seenIds = new Set(candidates.map((c) => c.id));
        const unlockedExtra = [];
        for (const entry of activeLocks) {
          if (seenIds.has(entry.noteId)) continue;
          const rec = await repo.findNote({ vaultId, noteId: entry.noteId });
          if (rec) {
            seenIds.add(rec.id);
            unlockedExtra.push(rec);
          }
        }
        all = await Promise.all([...candidates, ...unlockedExtra].map(async (record) => {
          const r = await readReadableContent(vaultId, record, sessionKey);
          return { ...record, raw: r.raw, content: r.content, locked: r.locked, unlocked: r.unlocked, lockSession: r.lockSession };
        }));
      } else {
        all = await loadAllReadableNotes(vaultId, sessionKey);
      }
      const nowDate = new Date(readNow());
      const items = [];
      const counts = { overdue: 0, today: 0, upcoming: 0, openChecklists: 0, completed: 0 };

      for (const note of all) {
        if (note.locked && !note.unlocked) continue;
        const raw = String(note.content || '');
        const fm = parseFrontmatter(raw);
        const extras = parseNoteExtras(raw);
        const bodyLines = raw.split(/\r?\n/);
        const tasks = [];
        let inFence = false;
        let inFm = false;
        for (let i = 0; i < bodyLines.length; i += 1) {
          const line = bodyLines[i];
          if (i === 0 && line.trim() === '---') { inFm = true; continue; }
          if (inFm) { if (line.trim() === '---') inFm = false; continue; }
          if (/^```|^~~~/.test(line.trim())) { inFence = !inFence; continue; }
          if (inFence) continue;
          const m = /^[ \t]*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
          if (m) {
            const checked = m[1].toLowerCase() === 'x';
            tasks.push({ lineIndex: i, text: m[2].trim(), checked });
            if (checked) counts.completed += 1;
            else counts.openChecklists += 1;
          }
        }
        const hasDue = Boolean(fm.due);
        const isTodo = Boolean(extras.todo);
        if (!hasDue && !isTodo && tasks.length === 0) continue;
        const status = hasDue ? dueStatus(fm.due, nowDate) : 'none';
        if (!extras.todoCompleted) {
          if (status === 'overdue') counts.overdue += 1;
          else if (status === 'today') counts.today += 1;
          else if (status === 'soon' || status === 'later') counts.upcoming += 1;
        } else {
          counts.completed += 1;
        }
        items.push({
          id: note.id,
          path: displayPathOf(note.path),
          title: fm.title || noteStemOf(note.path),
          category: fm.category || '',
          tags: fm.tags || [],
          due: fm.due || '',
          repeat: normalizeRepeat(extras.repeat || ''),
          dueStatus: status,
          todo: isTodo,
          todoCompleted: Boolean(extras.todoCompleted),
          tasks,
          updatedAt: new Date(note.updatedAt).toISOString(),
        });
      }

      const rank = { overdue: 0, today: 1, soon: 2, later: 3, none: 4 };
      items.sort((a, b) => {
        if (Boolean(a.todoCompleted) !== Boolean(b.todoCompleted)) return a.todoCompleted ? 1 : -1;
        if (rank[a.dueStatus] !== rank[b.dueStatus]) return rank[a.dueStatus] - rank[b.dueStatus];
        if (a.due && b.due && a.due !== b.due) return a.due.localeCompare(b.due);
        return b.updatedAt.localeCompare(a.updatedAt);
      });
      return { items, counts };
    },

    async toggleTask({ userId, noteId, lineIndex, checked, todoCompleted, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) throw noteNotFound();
      const r = await readReadableContent(vaultId, record, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      let nextPlain = r.content;
      let nextDueOut = '';
      let repeated = false;
      if (typeof todoCompleted === 'boolean') {
        const parsed = parseFrontmatter(nextPlain);
        const extras = parseNoteExtras(nextPlain);
        const repeatRule = normalizeRepeat(extras.repeat || '');
        if (todoCompleted && repeatRule && parsed.due) {
          // The day is over when it is over where the person lives, not on the server.
          const prefs = await repo.getPreferences?.({ vaultId });
          const today = localDate(now, prefs?.timeZone);
          const nextDue = nextRecurringDue(parsed.due, repeatRule, today, extras.repeatDay);
          const chosenDay = repeatDayFor(parsed.due, repeatRule, extras.repeatDay)
            || Number(/^\d{4}-\d{1,2}-(\d{1,2})/.exec(parsed.due)?.[1]);
          if (nextDue) {
            nextDueOut = nextDue;
            repeated = true;
            nextPlain = upsertFrontmatter(nextPlain, {
              title: parsed.title,
              category: parsed.category,
              tags: parsed.tags,
              pinned: parsed.pinned,
              due: nextDue,
              repeat: repeatRule,
              repeat_day: repeatDayFor(nextDue, repeatRule, chosenDay) || '',
              todo: true,
              todo_completed: false,
            });
          } else {
            nextPlain = upsertFrontmatter(nextPlain, { title: parsed.title, category: parsed.category, tags: parsed.tags, pinned: parsed.pinned, due: parsed.due || undefined, repeat: repeatRule || undefined, todo: true, todo_completed: todoCompleted });
          }
        } else {
          nextPlain = upsertFrontmatter(nextPlain, { title: parsed.title, category: parsed.category, tags: parsed.tags, pinned: parsed.pinned, due: parsed.due || undefined, repeat: repeatRule || undefined, todo: true, todo_completed: todoCompleted });
        }
      } else if (Number.isInteger(lineIndex) && lineIndex >= 0) {
        const eol = nextPlain.includes('\r\n') ? '\r\n' : '\n';
        const lines = nextPlain.split(/\r?\n/);
        if (lineIndex >= lines.length) throw new CloudError(400, 'invalid_request', 'Task line index out of range');
        const m = /^([ \t]*[-*]\s+\[)([ xX])(\]\s+.*)$/.exec(lines[lineIndex]);
        if (!m) throw new CloudError(400, 'invalid_request', 'Line is not a checklist task');
        const nextMark = checked === undefined ? (m[2].toLowerCase() === 'x' ? ' ' : 'x') : (checked ? 'x' : ' ');
        lines[lineIndex] = `${m[1]}${nextMark}${m[3]}`;
        nextPlain = lines.join(eol);
      } else {
        throw new CloudError(400, 'invalid_request', 'Provide lineIndex or todoCompleted');
      }
      const stored = r.locked ? sealWithSession(nextPlain, r.lockSession) : nextPlain;
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: record.currentVersion, storedContent: stored, now, summary: 'task_toggle' });
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return { id: updated.id, version: updated.currentVersion, ...(repeated ? { repeated: true, nextDue: nextDueOut } : {}) };
    },

    async getVapidPublicKey() {
      return { publicKey: (await getOrCreateVapidKeys()).publicKey };
    },

    async subscribePush({ userId, subscription, userAgent = null }) {
      return repo.upsertPushSubscription({ id: generateId(), userId, endpoint: subscription.endpoint, p256dh: subscription.keys.p256dh, auth: subscription.keys.auth, userAgent, now: readNow() });
    },

    async unsubscribePush({ userId, endpoint }) {
      await repo.deletePushSubscription?.({ userId, endpoint });
      return { removed: true };
    },

    async sendTestPush({ userId }) {
      const subs = (await repo.listPushSubscriptionsForUser?.(userId)) || [];
      return deliverWebPushBatch({
        subs,
        payload: { title: 'Monos Cloud', body: 'Push notifications are active.', url: '/tasks' },
        nowMs: readNow(),
      });
    },

    async checkDueReminders({ fetchImpl = globalThis.fetch } = {}) {
      if (!isRunning() || typeof repo.listAllVaults !== 'function') return { notified: 0 };
      const nowMs = readNow();
      let notified = 0;
      let vapid = null;

      for (const v of (await repo.listAllVaults()) || []) {
        if (typeof authRepo?.isUserDisabled === 'function' && await authRepo.isUserDisabled(v.userId)) continue;
        await ensureVaultIndexed(v.id);
        let list;
        const fastDue = hasIndex && typeof repo.listDueNotesForReminders === 'function';
        if (fastDue) {
          list = (await repo.listDueNotesForReminders({ vaultId: v.id })) || [];
        } else {
          list = hasIndex ? ((await repo.listIndexedNotes({ vaultId: v.id })) || []) : [];
        }
        if (list.length === 0) continue;
        const [prefs, subs] = await Promise.all([
          Promise.resolve(repo.getPreferences?.({ vaultId: v.id })).then((p) => p || {}),
          Promise.resolve(repo.listPushSubscriptionsForUser?.(v.userId)).then((s) => s || []),
        ]);
        const tz = typeof prefs.timeZone === 'string' && prefs.timeZone ? prefs.timeZone : 'UTC';
        for (const n of list) {
          if (!fastDue && (n.locked || n.todoCompleted || !n.due)) continue;
          const triggerAt = zonedToUtcMs(n.due, tz);
          if (!Number.isFinite(triggerAt) || triggerAt > nowMs || nowMs - triggerAt > 30 * 24 * 60 * 60 * 1000) continue;
          if (!fastDue && await repo.hasSentReminder?.({ vaultId: v.id, noteId: n.id, dueValue: n.due })) continue;
          await repo.markReminderSent?.({ vaultId: v.id, noteId: n.id, dueValue: n.due, now: nowMs });
          publishChange(v.userId, { kind: 'due_reminder', noteId: n.id, path: displayPathOf(n.path), title: n.title, due: n.due });
          notified += 1;
          if (subs.length > 0) {
            if (!vapid) vapid = await getOrCreateVapidKeys();
            await deliverWebPushBatch({
              subs,
              vapid,
              nowMs,
              fetchImpl,
              payload: { title: String(n.title || 'Reminder').slice(0, 120), body: `Due: ${String(n.due).replace('T', ' ').slice(0, 64)}`, url: `/notes/${n.id}`, tag: `monos-due-${n.id}` },
            });
          }
        }
      }
      return { notified };
    },

    // --- Public Note Shares ---
    async getNoteShare({ userId, noteId }) {
      const vaultId = await ensureVaultId(userId);
      if (!await repo.findNote({ vaultId, noteId })) throw noteNotFound();
      const share = await repo.findNoteShareByNoteId?.({ vaultId, noteId });
      if (!share || (share.expiresAt && share.expiresAt <= readNow())) return { shared: false };
      return formatPublicNoteShare(share);
    },

    async createNoteShare({ userId, noteId, expiresInDays = null, password = null, lang = 'ru' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      if (isLockedNote(await readRawContent(vaultId, existing))) throw lockedError();
      const token = generateId().replace(/-/g, '') + generateId().replace(/-/g, '').slice(0, 8);
      const saved = await repo.upsertNoteShare({
        token,
        vaultId,
        noteId,
        now,
        expiresAt: makeExpiry(now, expiresInDays),
        passwordHash: password ? createShareCredentials(password) : null,
        lang: lang === 'en' ? 'en' : 'ru',
      });
      return formatPublicNoteShare(saved);
    },

    async deleteNoteShare({ userId, noteId }) {
      await repo.deleteNoteShareByNoteId?.({ vaultId: await ensureVaultId(userId), noteId });
      return { shared: false };
    },

    // --- Shared Folders Between Users ---
    async listFolderShares({ userId }) {
      const [outgoing, incoming] = await Promise.all([
        repo.listOutgoingFolderShares?.(userId),
        repo.listIncomingFolderShares?.(userId),
      ]);
      return { outgoing: outgoing || [], incoming: incoming || [] };
    },

    async createFolderShare({ userId, ownerEmail, folderPath, email, permission = 'read' }) {
      const now = readNow();
      const cleanFolder = stripNotesPrefix(String(folderPath || '').trim()).replace(/\/+$/, '');
      if (!cleanFolder) throw new CloudError(400, 'invalid_path', 'Folder path is required');
      validatePortableFolderPath(cleanFolder);
      const targetUser = await resolveVerifiedShareRecipient(email, userId, 'folder');
      const ownerVaultId = await ensureVaultId(userId);
      const safePermission = normalizeSharePermission(permission);
      const share = await repo.upsertFolderShare({ id: generateId(), ownerVaultId, ownerUserId: userId, ownerEmail: ownerEmail || '', folderPath: cleanFolder, targetUserId: targetUser.id, targetEmail: targetUser.email, permission: safePermission, now });
      await emitNotification({ userId: targetUser.id, kind: 'folder_shared', actorEmail: ownerEmail || '', shareId: share.id, folderPath: cleanFolder, excerpt: safePermission, now });
      publishChange(userId, { kind: 'shares_changed' });
      publishChange(targetUser.id, { kind: 'shares_changed' });
      return share;
    },

    async updateFolderShare({ userId, shareId, permission }) {
      const updated = await repo.updateFolderSharePermission?.({ shareId, ownerUserId: userId, permission: normalizeSharePermission(permission) });
      if (!updated) throw new CloudError(404, 'not_found', 'Shared folder not found');
      publishChange(updated.ownerUserId, { kind: 'shares_changed' });
      publishChange(updated.targetUserId, { kind: 'shares_changed' });
      return updated;
    },

    async deleteFolderShare({ userId, shareId }) {
      const existing = await repo.findFolderShareById?.(shareId);
      if (!await repo.deleteFolderShare?.({ shareId, userId })) throw new CloudError(404, 'not_found', 'Shared folder not found');
      if (existing) {
        publishChange(existing.ownerUserId, { kind: 'shares_changed' });
        publishChange(existing.targetUserId, { kind: 'shares_changed' });
      }
      return { deleted: true };
    },

    // --- Shared Individual Notes Between Users ---
    async listNoteCollaborators({ userId, noteId }) {
      const vaultId = await ensureVaultId(userId);
      const rec = await repo.findNote({ vaultId, noteId });
      if (!rec) throw noteNotFound();
      return { collaborators: (await repo.listNoteUserSharesForNote?.({ ownerVaultId: vaultId, noteId: rec.id })) || [] };
    },

    async createNoteCollaborator({ userId, ownerEmail, noteId, email, permission = 'read' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const rec = await repo.findNote({ vaultId, noteId });
      if (!rec) throw noteNotFound();
      const raw = await readRawContent(vaultId, rec);
      if (isLockedNote(raw)) throw lockedError();
      const targetUser = await resolveVerifiedShareRecipient(email, userId, 'note');
      const safePermission = normalizeSharePermission(permission);
      const noteTitle = getNoteTitle(raw, rec.path);
      const share = await repo.upsertNoteUserShare({ id: generateId(), ownerVaultId: vaultId, ownerUserId: userId, ownerEmail: ownerEmail || '', noteId: rec.id, targetUserId: targetUser.id, targetEmail: targetUser.email, permission: safePermission, now });
      await emitNotification({ userId: targetUser.id, kind: 'note_shared', actorEmail: ownerEmail || '', noteId: rec.id, noteTitle, noteShareId: share.id, excerpt: safePermission, now });
      publishChange(userId, { kind: 'shares_changed' });
      publishChange(targetUser.id, { kind: 'shares_changed' });
      return { ...share, noteTitle, notePath: displayPathOf(rec.path) };
    },

    async updateNoteCollaborator({ userId, noteId, shareId, permission }) {
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNoteUserShareById?.(shareId);
      if (!existing || existing.ownerVaultId !== vaultId || existing.noteId !== noteId) throw new CloudError(404, 'not_found', 'Shared note access not found');
      const updated = await repo.updateNoteUserSharePermission?.({ shareId, ownerUserId: userId, permission: normalizeSharePermission(permission) });
      if (!updated) throw new CloudError(404, 'not_found', 'Shared note access not found');
      publishChange(updated.ownerUserId, { kind: 'shares_changed' });
      publishChange(updated.targetUserId, { kind: 'shares_changed' });
      return updated;
    },

    async deleteNoteCollaborator({ userId, noteId, shareId }) {
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNoteUserShareById?.(shareId);
      if (!existing || existing.ownerVaultId !== vaultId || existing.noteId !== noteId) throw new CloudError(404, 'not_found', 'Shared note access not found');
      if (!await repo.deleteNoteUserShare?.({ shareId, userId })) throw new CloudError(404, 'not_found', 'Shared note access not found');
      publishChange(existing.ownerUserId, { kind: 'shares_changed' });
      publishChange(existing.targetUserId, { kind: 'shares_changed' });
      return { deleted: true };
    },

    async deleteNoteUserShare({ userId, shareId }) {
      const existing = await repo.findNoteUserShareById?.(shareId);
      if (!await repo.deleteNoteUserShare?.({ shareId, userId })) throw new CloudError(404, 'not_found', 'Shared note access not found');
      if (existing) {
        publishChange(existing.ownerUserId, { kind: 'shares_changed' });
        publishChange(existing.targetUserId, { kind: 'shares_changed' });
      }
      return { deleted: true };
    },

    async listNoteUserShares({ userId }) {
      const enrich = async (list, { hideLocked = false } = {}) => {
        const out = [];
        for (const s of list) {
          const rec = await repo.findNote({ vaultId: s.ownerVaultId, noteId: s.noteId });
          if (!rec) continue;
          const raw = await readRawContent(s.ownerVaultId, rec);
          if (hideLocked && isLockedNote(raw)) continue;
          out.push({ ...s, noteTitle: isLockedNote(raw) ? noteStemOf(rec.path) : getNoteTitle(raw, rec.path), notePath: displayPathOf(rec.path) });
        }
        return out;
      };
      const [rawOut, rawIn] = await Promise.all([
        repo.listOutgoingNoteUserShares?.(userId),
        repo.listIncomingNoteUserShares?.(userId),
      ]);
      const [outgoing, incoming] = await Promise.all([
        enrich(rawOut || []),
        enrich(rawIn || [], { hideLocked: true }),
      ]);
      return { outgoing, incoming };
    },

    async readSharedNote({ userId, noteShareId }) {
      const { share, vaultId, record, raw } = await resolveNoteAccess({ userId, noteShareId });
      const note = presentNoteDetail(record, raw);
      note.openCommentsCount = (await repo.countOpenNoteComments?.({ vaultId, noteId: record.id })) || 0;
      const isOwner = share.ownerUserId === userId;
      return { share: { ...share, permission: isOwner ? 'write' : share.permission, isOwner, noteTitle: note.name, notePath: note.path }, note };
    },

    async updateSharedNote({ userId, noteShareId, content, baseVersion }) {
      const now = readNow();
      const { vaultId, ownerUserId, record } = await resolveNoteAccess({ userId, noteShareId, minPermission: 'write' });
      if (isLockedNote(content)) throw new CloudError(400, 'invalid_request', 'Collaborators cannot lock or encrypt a shared note');
      const updated = await writeVersionedNote({ vaultId, noteId: record.id, baseVersion, storedContent: content, now, summary: 'shared_edited' });
      await publishToNoteParticipants({ vaultId, ownerUserId, noteId: updated.id, notePath: updated.path, event: { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion } });
      return { note: presentNoteDetail(updated, content) };
    },

    async getSharedNoteAttachmentBlob({ userId, noteShareId, attachmentPath }) {
      const { vaultId, record, raw } = await resolveNoteAccess({ userId, noteShareId });
      const clean = stripNotesPrefix(String(attachmentPath || ''));
      validateAttachmentPath(clean);
      const noteDir = noteFolderOf(record.path);
      if (!clean.startsWith(noteDir ? `${noteDir}/_attachments/` : '_attachments/')) throw new CloudError(404, 'not_found', 'Attachment not found');
      const item = await repo.findAttachmentByPath({ vaultId, path: clean });
      if (!item) throw new CloudError(404, 'not_found', 'Attachment not found');
      const referenced = extractAttachmentRefs(raw);
      const tracked = (await repo.getVaultKv?.({ vaultId, key: `shared_note_atts:${record.id}` })) || [];
      if (!referenced.has(item.name) && !(Array.isArray(tracked) && tracked.includes(item.name))) throw new CloudError(404, 'not_found', 'Attachment not found');
      const data = await objects.getBlob({ vaultId, blobId: item.blobId });
      if (!data) throw new CloudError(404, 'not_found', 'Attachment data not found');
      return { item, data };
    },

    async uploadSharedNoteAttachment({ userId, noteShareId, name, data, tempPath, size, sha256 }) {
      const { vaultId, ownerUserId, record } = await resolveNoteAccess({ userId, noteShareId, minPermission: 'write', allowLocked: true });
      const uploaded = await attachments.uploadAttachment({ userId: ownerUserId, noteId: record.id, name, data, tempPath, size, sha256 });
      if (uploaded?.name) {
        const key = `shared_note_atts:${record.id}`;
        const prev = await repo.getVaultKv?.({ vaultId, key });
        await repo.setVaultKv?.({ vaultId, key, value: [...new Set([...(Array.isArray(prev) ? prev : []), uploaded.name])].slice(-500) });
      }
      return uploaded;
    },

    async listSharedFolderNotes({ userId, shareId }) {
      const { share, vaultId } = await resolveNoteAccess({ userId, shareId, allowLocked: true });
      const prefix = `${share.folderPath}/`;
      const records = (await repo.listAllNotes({ vaultId })).filter((r) => r.path.startsWith(prefix)).sort((a, b) => b.updatedAt - a.updatedAt);
      const list = [];
      for (const rec of records) {
        const raw = await readRawContent(vaultId, rec);
        if (!isLockedNote(raw)) list.push(presentNoteSummary(rec, raw));
      }
      const isOwner = share.ownerUserId === userId;
      return { share: { ...share, permission: isOwner ? 'write' : share.permission, isOwner }, notes: list };
    },

    async readSharedFolderNote({ userId, shareId, noteId }) {
      const { share, vaultId, record, raw } = await resolveNoteAccess({ userId, shareId, noteId });
      const note = presentNoteDetail(record, raw);
      note.openCommentsCount = (await repo.countOpenNoteComments?.({ vaultId, noteId: record.id })) || 0;
      const isOwner = share.ownerUserId === userId;
      return { share: { ...share, permission: isOwner ? 'write' : share.permission, isOwner }, note };
    },

    async updateSharedFolderNote({ userId, shareId, noteId, content, baseVersion }) {
      const now = readNow();
      const { vaultId, ownerUserId, record } = await resolveNoteAccess({ userId, shareId, noteId, minPermission: 'write' });
      if (isLockedNote(content)) throw new CloudError(400, 'invalid_request', 'Collaborators cannot lock or encrypt a shared note');
      const updated = await writeVersionedNote({ vaultId, noteId: record.id, baseVersion, storedContent: content, now, summary: 'shared_edited' });
      await publishToNoteParticipants({ vaultId, ownerUserId, noteId: updated.id, notePath: updated.path, event: { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion } });
      return { note: presentNoteDetail(updated, content) };
    },

    async createSharedFolderNote({ userId, shareId, title, content = '' }) {
      const { share, vaultId, ownerUserId } = await resolveNoteAccess({ userId, shareId, minPermission: 'write', allowLocked: true });
      const rawTitle = String(title || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!rawTitle) throw new CloudError(400, 'invalid_request', 'Note title is required');
      const portablePath = `${share.folderPath}/${rawTitle}.md`;
      validatePortableNotePath(portablePath);
      const body = String(content || '');
      if (isLockedNote(body)) throw new CloudError(400, 'invalid_request', 'Collaborators cannot lock or encrypt a shared note');
      const fullContent = body.startsWith('---') ? body : `---\ntitle: ${JSON.stringify(rawTitle)}\ncategory: ${JSON.stringify(share.folderPath)}\n---\n\n${body}\n`;
      const created = await notes.createNote({ userId: ownerUserId, path: portablePath, content: fullContent });
      await publishToNoteParticipants({ vaultId, ownerUserId, noteId: created.id, notePath: portablePath, event: { kind: 'note_created', noteId: created.id, path: displayPathOf(created.path) } });
      return { note: created };
    },

    async getSharedFolderAttachmentBlob({ userId, shareId, attachmentPath }) {
      const { share, vaultId } = await resolveNoteAccess({ userId, shareId, allowLocked: true });
      const clean = stripNotesPrefix(String(attachmentPath || ''));
      validateAttachmentPath(clean);
      if (!clean.startsWith(`${share.folderPath}/`)) throw new CloudError(404, 'not_found', 'Attachment not found');
      const item = await repo.findAttachmentByPath({ vaultId, path: clean });
      if (!item) throw new CloudError(404, 'not_found', 'Attachment not found');
      const data = await objects.getBlob({ vaultId, blobId: item.blobId });
      if (!data) throw new CloudError(404, 'not_found', 'Attachment data not found');
      return { item, data };
    },

    async uploadSharedFolderAttachment({ userId, shareId, noteId, name, data, tempPath, size, sha256 }) {
      const { share, ownerUserId, record } = await resolveNoteAccess({ userId, shareId, noteId, minPermission: 'write', allowLocked: true });
      return attachments.uploadAttachment({
        userId: ownerUserId,
        noteId: record ? record.id : undefined,
        folder: record ? undefined : share.folderPath,
        name,
        data,
        tempPath,
        size,
        sha256,
      });
    },

    // --- Notifications (Inbox) ---
    async listNotifications({ userId, unreadOnly = false, limit = 50 }) {
      const [notifications, unreadCount] = await Promise.all([
        repo.listNotifications?.({ userId, unreadOnly: Boolean(unreadOnly), limit }),
        repo.countUnreadNotifications?.(userId),
      ]);
      return {
        notifications: notifications || [],
        unreadCount: unreadCount || 0,
      };
    },

    async markNotificationRead({ userId, notificationId }) {
      const notification = await repo.markNotificationRead?.({ userId, notificationId, now: readNow() });
      if (!notification) throw new CloudError(404, 'not_found', 'Notification not found');
      publishChange(userId, { kind: 'notifications_changed', notificationId });
      return { notification, unreadCount: (await repo.countUnreadNotifications?.(userId)) || 0 };
    },

    async markAllNotificationsRead({ userId }) {
      const updated = (await repo.markAllNotificationsRead?.({ userId, now: readNow() })) || 0;
      publishChange(userId, { kind: 'notifications_changed' });
      return { updated, unreadCount: 0 };
    },

    // --- Threaded Note Comments & @mentions ---
    async listComments({ userId, noteId, shareId = '', noteShareId = '' }) {
      const access = await resolveNoteAccess({ userId, noteId, shareId, noteShareId });
      const ownerEmail = (shareId || noteShareId)
        ? access.ownerEmail
        : ((typeof authRepo?.findUserById === 'function' ? (await authRepo.findUserById(userId))?.email : '') || '');
      const participants = await resolveParticipantRecipients({ ownerVaultId: access.vaultId, ownerUserId: access.ownerUserId, ownerEmail, noteId: access.record.id, notePath: access.record.path });
      const collaborators = [];
      const seen = new Set();
      for (const c of participants.values()) {
        if (!c?.userId || !c?.email || seen.has(c.userId)) continue;
        seen.add(c.userId);
        collaborators.push({ userId: c.userId, email: c.email });
      }
      const comments = (await repo.listNoteComments?.({ vaultId: access.vaultId, noteId: access.record.id })) || [];
      return { comments, collaborators, canWrite: access.canWrite };
    },

    async createComment({ userId, authorEmail, noteId, shareId = '', noteShareId = '', body, quote = '', parentId = null }) {
      const cleanBody = String(body || '').trim();
      if (!cleanBody) throw new CloudError(400, 'invalid_request', 'Comment text is required');
      if (cleanBody.length > 4000) throw new CloudError(400, 'invalid_request', 'Comment is too long');
      const now = readNow();
      const access = await resolveNoteAccess({ userId, noteId, shareId, noteShareId, minPermission: 'comment' });
      const { vaultId, ownerUserId, record: rec, raw } = access;
      const ownerEmail = (shareId || noteShareId) ? access.ownerEmail : (authorEmail || '');

      let normalizedParent = null;
      let parentComment = null;
      if (parentId) {
        const parent = await repo.findNoteCommentById?.({ vaultId, commentId: parentId });
        if (!parent || parent.noteId !== rec.id || parent.parentId) throw new CloudError(400, 'invalid_request', 'Invalid parent comment');
        normalizedParent = parent.id;
        parentComment = parent;
      }

      const comment = await repo.createNoteComment({
        id: generateId(),
        vaultId,
        noteId: rec.id,
        parentId: normalizedParent,
        authorUserId: userId,
        authorEmail: String(authorEmail || ''),
        quote: normalizedParent ? '' : String(quote || '').trim().slice(0, 500),
        body: cleanBody,
        now,
      });

      try { onCommentsChanged?.(vaultId, rec.id); } catch { /* ignore */ }
      const participants = await resolveParticipantRecipients({ ownerVaultId: vaultId, ownerUserId, ownerEmail, noteId: rec.id, notePath: rec.path });
      for (const participantId of participants.keys()) publishChange(participantId, { kind: 'comments_changed', noteId: rec.id, path: displayPathOf(rec.path) });

      const excerpt = cleanBody.slice(0, 140);
      const noteTitle = getNoteTitle(raw, rec.path);
      const notifiedIds = new Set([userId]);
      const mentionedEmails = new Set([...cleanBody.matchAll(/@([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/gi)].map((m) => m[1].toLowerCase()));
      if (mentionedEmails.size > 0) {
        let vapid = null;
        for (const [targetId, targetMeta] of participants.entries()) {
          if (notifiedIds.has(targetId) || !mentionedEmails.has(String(targetMeta.email || '').toLowerCase())) continue;
          notifiedIds.add(targetId);
          const targetShareId = targetId === ownerUserId ? null : (targetMeta.shareId || null);
          const targetNoteShareId = targetId === ownerUserId ? null : (targetMeta.noteShareId || null);
          await emitNotification({ userId: targetId, kind: 'mention', actorEmail: String(authorEmail || ''), noteId: rec.id, noteTitle, shareId: targetShareId, noteShareId: targetNoteShareId, excerpt, now });
          publishChange(targetId, { kind: 'mention', noteId: rec.id, notePath: displayPathOf(rec.path), noteTitle, shareId: targetShareId || '', noteShareId: targetNoteShareId || '', authorEmail: String(authorEmail || ''), excerpt });
          const subs = (await repo.listPushSubscriptionsForUser?.(targetId)) || [];
          if (subs.length > 0) {
            if (!vapid) vapid = await getOrCreateVapidKeys();
            const targetUrl = targetNoteShareId ? `/shared/note/${targetNoteShareId}?comments=1` : (targetShareId ? `/shared/${targetShareId}/${rec.id}?comments=1` : `/notes/${rec.id}?comments=1`);
            void deliverWebPushBatch({
              subs,
              vapid,
              nowMs: now,
              payload: { title: `${String(authorEmail || 'Someone')} mentioned you`, body: excerpt.slice(0, 120), url: targetUrl, tag: `monos-mention-${comment.id}` },
            }).catch(() => {});
          }
        }
      }

      const replyTargets = new Set();
      if (parentComment) {
        replyTargets.add(parentComment.authorUserId);
        for (const c of (await repo.listNoteComments?.({ vaultId, noteId: rec.id })) || []) {
          if (c.parentId === parentComment.id) replyTargets.add(c.authorUserId);
        }
      } else if (ownerUserId) {
        replyTargets.add(ownerUserId);
      }
      for (const targetId of replyTargets) {
        if (notifiedIds.has(targetId)) continue;
        const targetMeta = participants.get(targetId);
        if (!targetMeta) continue;
        notifiedIds.add(targetId);
        await emitNotification({
          userId: targetId,
          kind: 'comment_reply',
          actorEmail: String(authorEmail || ''),
          noteId: rec.id,
          noteTitle,
          shareId: targetId === ownerUserId ? null : (targetMeta.shareId || null),
          noteShareId: targetId === ownerUserId ? null : (targetMeta.noteShareId || null),
          excerpt,
          now,
        });
      }
      return { comment };
    },

    async updateComment({ userId, actorEmail, noteId, shareId = '', noteShareId = '', commentId, body, resolved }) {
      const now = readNow();
      const { vaultId, ownerUserId, record: rec, canWrite } = await resolveNoteAccess({ userId, noteId, shareId, noteShareId, allowLocked: true });
      const existing = await repo.findNoteCommentById?.({ vaultId, commentId });
      if (!existing || existing.noteId !== rec.id) throw new CloudError(404, 'not_found', 'Comment not found');
      const patch = {};
      if (body !== undefined) {
        if (existing.authorUserId !== userId) throw new CloudError(403, 'forbidden', 'Only the author can edit this comment');
        const cleanBody = String(body || '').trim();
        if (!cleanBody || cleanBody.length > 4000) throw new CloudError(400, 'invalid_request', 'Invalid comment text');
        patch.body = cleanBody;
      }
      if (resolved !== undefined) {
        if (!canWrite && existing.authorUserId !== userId && ownerUserId !== userId) throw new CloudError(403, 'forbidden', 'Forbidden');
        patch.resolvedAt = resolved ? now : null;
        patch.resolvedBy = resolved ? String(actorEmail || '') : null;
      }
      const updated = await repo.updateNoteComment({ vaultId, commentId, ...patch, now });
      try { onCommentsChanged?.(vaultId, rec.id); } catch { /* ignore */ }
      await publishToNoteParticipants({ vaultId, ownerUserId, noteId: rec.id, notePath: rec.path, event: { kind: 'comments_changed', noteId: rec.id, path: displayPathOf(rec.path) } });
      return { comment: updated };
    },

    async deleteComment({ userId, noteId, shareId = '', noteShareId = '', commentId }) {
      const { vaultId, ownerUserId, record: rec } = await resolveNoteAccess({ userId, noteId, shareId, noteShareId, allowLocked: true });
      const existing = await repo.findNoteCommentById?.({ vaultId, commentId });
      if (!existing || existing.noteId !== rec.id) throw new CloudError(404, 'not_found', 'Comment not found');
      if (existing.authorUserId !== userId && ownerUserId !== userId) throw new CloudError(403, 'forbidden', 'Only the author or owner can delete this comment');
      await repo.deleteNoteComment({ vaultId, commentId });
      try { onCommentsChanged?.(vaultId, rec.id); } catch { /* ignore */ }
      await publishToNoteParticipants({ vaultId, ownerUserId, noteId: rec.id, notePath: rec.path, event: { kind: 'comments_changed', noteId: rec.id, path: displayPathOf(rec.path) } });
      return { deleted: true };
    },

    // --- Public Folder Mini-Sites ---
    async listPublicFolderShares({ userId }) {
      const list = (await repo.listFolderPublicShares?.(await ensureVaultId(userId))) || [];
      return { shares: list.map(formatPublicFolderShare) };
    },

    async createPublicFolderShare({ userId, folderPath, title = '', password = null, expiresInDays = null, allowCopy = true, lang = 'ru', customDomain = null }) {
      const now = readNow();
      const cleanFolder = stripNotesPrefix(String(folderPath || '').trim()).replace(/\/+$/, '');
      if (!cleanFolder) throw new CloudError(400, 'invalid_path', 'Folder path is required');
      validatePortableFolderPath(cleanFolder);
      const vaultId = await ensureVaultId(userId);
      const normalizedDomain = normalizeCustomDomain(customDomain, reservedHostSet);
      if (normalizedDomain) {
        const occupied = await repo.findFolderPublicShareByDomain?.(normalizedDomain);
        if (occupied && !(occupied.vaultId === vaultId && occupied.folderPath === cleanFolder)) {
          throw new CloudError(409, 'domain_in_use', 'This custom domain is already bound to another section');
        }
      }
      const token = generateId().replace(/-/g, '') + generateId().replace(/-/g, '').slice(0, 8);
      const saved = await repo.upsertFolderPublicShare({
        token,
        vaultId,
        folderPath: cleanFolder,
        title: String(title || '').trim().slice(0, 120),
        allowCopy: Boolean(allowCopy),
        now,
        expiresAt: makeExpiry(now, expiresInDays),
        passwordHash: password ? createShareCredentials(password) : null,
        lang: lang === 'en' ? 'en' : 'ru',
        customDomain: normalizedDomain,
      });
      return formatPublicFolderShare(saved);
    },

    async deletePublicFolderShare({ userId, folderPath }) {
      const cleanFolder = stripNotesPrefix(String(folderPath || '').trim()).replace(/\/+$/, '');
      if (!cleanFolder) throw new CloudError(400, 'invalid_path', 'Folder path is required');
      await repo.deleteFolderPublicShareByPath?.({ vaultId: await ensureVaultId(userId), folderPath: cleanFolder });
      return { shared: false, folderPath: cleanFolder };
    },

    async duplicatePublicShare({ userId, kind, token, password = '', targetFolder = '' }) {
      const now = readNow();
      const cleanToken = String(token || '').trim();
      if (!cleanToken || cleanToken.length < 16) throw new CloudError(404, 'not_found', 'Shared link not found');
      const targetVaultId = await ensureVaultId(userId);
      const cleanTarget = stripNotesPrefix(String(targetFolder || '').trim()).replace(/\/+$/, '');
      if (cleanTarget) validatePortableFolderPath(cleanTarget);

      const copyReferencedAttachments = async ({ sourceVaultId, sourceNotePath, targetNotePath, content }) => {
        const refs = extractAttachmentRefs(content);
        if (refs.size === 0) return 0;
        const srcDir = noteFolderOf(sourceNotePath);
        const dstDir = noteFolderOf(targetNotePath);
        const allAtts = await repo.listAttachments({ vaultId: sourceVaultId });
        let count = 0;
        for (const name of refs) {
          const candidatePath = srcDir ? `${srcDir}/_attachments/${name}` : `_attachments/${name}`;
          const item = allAtts.find((a) => a.path === candidatePath) || allAtts.find((a) => a.name === name);
          if (!item) continue;
          const blob = await objects.getBlob({ vaultId: sourceVaultId, blobId: item.blobId });
          if (!blob) continue;
          await attachments.uploadAttachment({ userId, folder: dstDir || '', name: item.name, data: blob, size: blob.length, sha256: createHash('sha256').update(blob).digest('hex') });
          count += 1;
        }
        return count;
      };

      if (kind === 'note') {
        const share = await repo.findNoteShareByToken?.(cleanToken);
        if (!share || (share.expiresAt && share.expiresAt < now)) throw new CloudError(404, 'not_found', 'Shared note not found');
        if (share.passwordHash && !verifySharePassword(password, share.passwordHash)) throw new CloudError(403, 'wrong_password', 'Password required to copy this note');
        const src = await repo.findNote({ vaultId: share.vaultId, noteId: share.noteId });
        if (!src) throw new CloudError(404, 'not_found', 'Shared note not found');
        const raw = await readRawContent(share.vaultId, src);
        if (isLockedNote(raw)) throw lockedError();
        const destFolder = cleanTarget || 'Shared Copies';
        await repo.createFolder?.({ vaultId: targetVaultId, path: destFolder });
        const created = await notes.createUniqueNote({ userId, desiredPath: `${destFolder}/${path.posix.basename(src.path)}`, content: raw, style: 'parens' });
        const importedAttachments = await copyReferencedAttachments({ sourceVaultId: share.vaultId, sourceNotePath: src.path, targetNotePath: stripNotesPrefix(created.path), content: raw });
        return { importedNotes: 1, importedAttachments, firstNoteId: created.id, targetFolder: destFolder };
      }

      if (kind === 'folder') {
        const share = await repo.findFolderPublicShareByToken?.(cleanToken);
        if (!share || (share.expiresAt && share.expiresAt < now)) throw new CloudError(404, 'not_found', 'Shared section not found');
        if (!share.allowCopy) throw new CloudError(403, 'copy_disabled', 'Copying is disabled for this shared section');
        if (share.passwordHash && !verifySharePassword(password, share.passwordHash)) throw new CloudError(403, 'wrong_password', 'Password required to copy this section');
        const prefix = `${share.folderPath}/`;
        const records = (await repo.listAllNotes({ vaultId: share.vaultId })).filter((r) => r.path.startsWith(prefix)).sort((a, b) => a.path.localeCompare(b.path));
        const baseName = path.posix.basename(share.folderPath) || 'Shared';
        const existingFolders = new Set(await repo.listFolders({ vaultId: targetVaultId }));
        let destFolder = cleanTarget || baseName;
        if (!cleanTarget) {
          for (let i = 2; existingFolders.has(destFolder) && i <= 50; i += 1) destFolder = `${baseName} (${i})`;
        }
        await repo.createFolder?.({ vaultId: targetVaultId, path: destFolder });
        let importedNotes = 0;
        let importedAttachments = 0;
        let firstNoteId = null;
        for (const rec of records) {
          const raw = await readRawContent(share.vaultId, rec);
          if (isLockedNote(raw)) continue;
          const created = await notes.createUniqueNote({ userId, desiredPath: `${destFolder}/${rec.path.slice(prefix.length)}`, content: raw, style: 'parens' });
          if (!firstNoteId) firstNoteId = created.id;
          importedNotes += 1;
          importedAttachments += await copyReferencedAttachments({ sourceVaultId: share.vaultId, sourceNotePath: rec.path, targetNotePath: stripNotesPrefix(created.path), content: raw });
        }
        return { importedNotes, importedAttachments, firstNoteId, targetFolder: destFolder };
      }

      throw new CloudError(400, 'invalid_request', 'Share kind must be note or folder');
    },
  };
}
