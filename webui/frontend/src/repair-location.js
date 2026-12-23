// Imported first in main.js: routing reads the address when the app mounts, and malformed
// percent sequences should be repaired before any route matching runs.
import { repairPercentEncoding } from './lib/note-url.js';

const repaired = repairPercentEncoding(window.location.pathname);
if (repaired !== window.location.pathname) {
  window.history.replaceState({}, '', repaired + window.location.search + window.location.hash);
}
