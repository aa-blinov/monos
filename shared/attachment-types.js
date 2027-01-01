import path from 'node:path';

export const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.tiff': 'image/tiff',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.zip': 'application/zip',
  '.e2ee': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

export const RENDERABLE_IMAGE_MIMES = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.svg', 'image/svg+xml'],
  ['.pdf', 'application/pdf'],
]);

export const RENDERABLE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp', '.heic', '.tiff',
  '.pdf',
  '.mp3', '.m4a', '.wav', '.ogg', '.webm', '.flac', '.aac', '.opus',
]);

export const KIND_BY_EXT = new Map([
  ['.jpg', 'image'], ['.jpeg', 'image'], ['.png', 'image'], ['.gif', 'image'],
  ['.webp', 'image'], ['.avif', 'image'], ['.svg', 'image'], ['.bmp', 'image'],
  ['.heic', 'image'], ['.tiff', 'image'],
  ['.pdf', 'pdf'],
  ['.mp4', 'video'], ['.mov', 'video'], ['.webm', 'video'], ['.m4v', 'video'],
  ['.mkv', 'video'], ['.avi', 'video'],
  ['.mp3', 'audio'], ['.m4a', 'audio'], ['.wav', 'audio'], ['.ogg', 'audio'],
  ['.flac', 'audio'], ['.aac', 'audio'], ['.opus', 'audio'],
]);

export const MIME_EXT_MAP = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/tiff': '.tiff',
  'application/pdf': '.pdf',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/flac': '.flac',
  'audio/aac': '.aac',
  'audio/opus': '.opus',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/json': '.json',
  'application/zip': '.zip',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
};

export function attachmentMimeForPath(filePath) {
  return MIME_BY_EXT[path.extname(String(filePath ?? '')).toLowerCase()] || 'application/octet-stream';
}

export function attachmentKind(name) {
  return KIND_BY_EXT.get(path.extname(String(name ?? '')).toLowerCase()) || 'file';
}

export function isRenderableAttachment(filePath) {
  return RENDERABLE_EXTS.has(path.extname(String(filePath ?? '')).toLowerCase());
}
