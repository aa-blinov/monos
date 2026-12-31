import fs from 'fs';
import { getDb } from '../database.js';
import { httpError, readTextFile, relPath, resolveNotesPath, writeFileAtomic } from '../utils.js';
import { findTrashedRow } from '../trash.js';
import { indexFileSafely } from '../indexing.js';
import { rewriteNoteFile } from '../link-rename.js';
import { forgetSession, isLockedNote, lockContent, rememberSession, unlockContent } from '../note-lock.js';
import { requireQueryPath } from './validate.js';

// Locking is opt-in and explicit: a note is sealed with a passphrase only when the person asks for it, and
// it goes back to plain text only when they ask to remove the lock.

function noteFile(filePath) {
  const fullPath = resolveNotesPath(filePath);
  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    if (findTrashedRow(getDb(), relPath(fullPath))) throw httpError(410, 'File is in trash', 'trashed');
    throw httpError(404, 'File not found', 'not_found');
  }
  return fullPath;
}

function passphraseOf(req) {
  const passphrase = req.body?.passphrase;
  if (typeof passphrase !== 'string' || passphrase.length === 0) throw httpError(400, 'Enter the passphrase');
  return passphrase;
}

function writeKeepingTime(fullPath, text) {
  const { atime, mtime } = fs.statSync(fullPath);
  writeFileAtomic(fullPath, text, 'utf-8');
  fs.utimesSync(fullPath, atime, mtime);
}

export function registerLockRoutes(app) {
  app.post('/api/file/lock', (req, res) => {
    const filePath = relPath(resolveNotesPath(requireQueryPath(req)));
    const fullPath = noteFile(filePath);
    const passphrase = passphraseOf(req);
    if (isLockedNote(readTextFile(fullPath))) throw httpError(400, 'The note is already locked');
    let session = null;
    let sealedText = null;
    rewriteNoteFile(fullPath, (text) => {
      const locked = lockContent(text, passphrase);
      session = locked.session;
      sealedText = locked.text;
      return { content: locked.text, count: 1 };
    });
    rememberSession(filePath, session);
    indexFileSafely(fullPath, sealedText ?? readTextFile(fullPath));
    res.json({ locked: true, unlocked: true });
  });

  app.post('/api/file/unlock', (req, res) => {
    const filePath = relPath(resolveNotesPath(requireQueryPath(req)));
    const fullPath = noteFile(filePath);
    const stored = readTextFile(fullPath);
    if (!isLockedNote(stored)) throw httpError(400, 'The note is not locked');
    const { session } = unlockContent(stored, passphraseOf(req));
    rememberSession(filePath, session);
    res.json({ locked: true, unlocked: true });
  });

  app.post('/api/file/relock', (req, res) => {
    const filePath = relPath(resolveNotesPath(requireQueryPath(req)));
    const fullPath = noteFile(filePath);
    if (!isLockedNote(readTextFile(fullPath))) throw httpError(400, 'The note is not locked');
    forgetSession(filePath);
    res.json({ locked: true, unlocked: false });
  });

  app.post('/api/file/unprotect', (req, res) => {
    const filePath = relPath(resolveNotesPath(requireQueryPath(req)));
    const fullPath = noteFile(filePath);
    const stored = readTextFile(fullPath);
    if (!isLockedNote(stored)) throw httpError(400, 'The note is not locked');
    const { plaintext } = unlockContent(stored, passphraseOf(req));
    writeKeepingTime(fullPath, plaintext);
    forgetSession(filePath);
    indexFileSafely(fullPath, plaintext);
    res.json({ locked: false, unlocked: false });
  });
}
