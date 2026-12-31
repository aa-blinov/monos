import { httpError } from './utils.js';
import { createLockCodec, isLockedNoteCore } from '../../shared/note-lock-core.js';

// Locked notes (opt-in). The key stays in memory for the session (see rememberSession);
// a restart needs the passphrase again. Crypto and envelope validation live in shared/note-lock-core.js.

export function isLockedNote(text) {
  return isLockedNoteCore(text);
}

const codec = createLockCodec({
  makeError: (status, code, detail) => httpError(status, detail, code),
});

export const { lockContent, unlockContent, readWithSession, sealWithSession } = codec;

// Keys of the notes unlocked in this session, by note path. Nothing about them is written to disk.
const sessions = new Map();

export function rememberSession(notePath, session) {
  sessions.set(notePath, session);
}

export function sessionFor(notePath) {
  return sessions.get(notePath) || null;
}

export function forgetSession(notePath) {
  sessions.delete(notePath);
}

/** Every unlock session forgotten: a sealed note is sealed again for everyone (the e2e vault reset). */
export function clearNoteSessions() {
  sessions.clear();
}

// A note that moved keeps its key, and so does every note inside a folder that moved.
export function moveSession(oldPath, newPath) {
  for (const key of [...sessions.keys()]) {
    if (key === oldPath || key.startsWith(`${oldPath}/`)) {
      const value = sessions.get(key);
      sessions.delete(key);
      sessions.set(`${newPath}${key.slice(oldPath.length)}`, value);
    }
  }
}
