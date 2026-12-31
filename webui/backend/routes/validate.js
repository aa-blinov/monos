import { httpError } from '../utils.js';

export function requireQueryPath(req) {
  const { path: filePath } = req.query;
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw httpError(400, 'Path query parameter required');
  }
  return filePath;
}

export function requireBodyFields(req, ...fields) {
  const missing = fields.filter((field) => {
    const value = req.body?.[field];
    return value === undefined || value === null;
  });

  if (missing.length > 0) {
    throw httpError(400, `Missing required fields: ${missing.join(', ')}`);
  }
}
