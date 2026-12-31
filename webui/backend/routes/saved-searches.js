import fs from 'fs';
import path from 'path';
import { NOTES_DIR } from '../config.js';
import { nowISO, writeFileAtomic } from '../utils.js';

const SETTINGS_DIR_NAME = '.monos';
const SAVED_SEARCHES_NAME = 'saved-searches.json';
const MAX_QUERY_LENGTH = 500;

const settingsPath = (baseDir) => path.join(baseDir, SETTINGS_DIR_NAME, SAVED_SEARCHES_NAME);

function normalizeSearch(search, index) {
  const query = String(search?.query || '').trim().slice(0, MAX_QUERY_LENGTH);
  if (!query) return null;
  const name = String(search?.name || '').trim().slice(0, 80) || query.slice(0, 40);
  return {
    id: String(search?.id || `saved-${Date.now()}-${index}`),
    name,
    query,
    createdAt: String(search?.createdAt || nowISO()),
  };
}

function normalizeList(value) {
  return Array.isArray(value) ? value.map((search, index) => normalizeSearch(search, index)).filter(Boolean) : [];
}

export function readSavedSearches(baseDir = NOTES_DIR) {
  const filePath = settingsPath(baseDir);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return normalizeList(Array.isArray(parsed) ? parsed : parsed?.searches);
  } catch {
    return [];
  }
}

export function writeSavedSearches(value, baseDir = NOTES_DIR) {
  const filePath = settingsPath(baseDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const normalized = normalizeList(Array.isArray(value) ? value : value?.searches);
  writeFileAtomic(filePath, `${JSON.stringify(normalized, null, 2)}\n`, 'utf-8');
  return normalized;
}

export function registerSavedSearchRoutes(app) {
  app.get('/api/saved-searches', (_req, res) => {
    res.json(readSavedSearches());
  });

  app.put('/api/saved-searches', (req, res) => {
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ detail: 'Request body must be an object' });
    }
    res.json(writeSavedSearches(req.body));
  });
}
