import { CloudError } from '../errors.js';
import { createLockCodec, isClientE2eeNote, isLockedNoteCore } from '../../../../shared/note-lock-core.js';

export { isClientE2eeNote };

export function isLockedNote(text) {
  return isLockedNoteCore(text, { includeE2ee: true });
}

const codec = createLockCodec({
  makeError: (status, code, detail) => new CloudError(status, code, detail),
});

export const { lockContent, unlockContent, readWithSession, sealWithSession } = codec;
