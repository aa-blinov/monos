export const COLLAB_PALETTE = [
  '#b55319',
  '#2f6f4e',
  '#2b5f8c',
  '#7d4e8d',
  '#9a6b16',
  '#a33b3b',
];

export function collabColorFor(userId) {
  const s = String(userId || 'anon');
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  }
  return COLLAB_PALETTE[Math.abs(hash) % COLLAB_PALETTE.length];
}

export function collabDisplayName(email) {
  const raw = String(email || '').trim();
  if (!raw) return 'Guest';
  const at = raw.indexOf('@');
  return at > 0 ? raw.slice(0, at) : raw;
}
