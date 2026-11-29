/**
 * The mode a note opens in.
 *
 * A note here is a file in git, so the person who reads the bytes before a commit wants every note to open as
 * source, not to switch the view again for each one. The mode is a setting, not a screen state: the switch in the
 * note header writes it, the next note reads it, and Settings → Appearance shows it beside the other reading
 * settings. A note holding raw HTML still opens as source whatever is chosen — the visual editor would save its tags
 * as `&lt;div&gt;` — and goes back to the chosen mode when the next note has no HTML.
 */
import { persisted } from './stores/persisted.js';

export const NOTE_MODES = ['rich', 'source'];

/** Anything unrecognised is the visual editor, which is what a person who never chose anything gets. */
export function normalizeNoteMode(value) {
  return NOTE_MODES.includes(String(value)) ? String(value) : 'rich';
}

/** The saved choice: 'rich' | 'source'. */
export const noteMode = persisted('noteMode', 'rich', { server: true, deserialize: normalizeNoteMode });

export function modeForNote(noteModeValue, hasRawHtml) {
  return normalizeNoteMode(noteModeValue) === 'source' || Boolean(hasRawHtml) ? 'source' : 'rich';
}
