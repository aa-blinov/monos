// The editor's keydown/keyup routing lifted out of RichEditor.svelte: which open menu (wiki
// suggestions first, then the slash menu) claims a key, and what happens with it. The component
// performs the action — preventDefault, stepping its controllers, executing a command — this module
// only decides, so the precedence tests headlessly.
//
// Precedence is part of the decision, not an accident of nesting: wiki suggestions claim their keys
// before the slash menu does, and a key neither menu claims falls through — including an unmodified
// '/' typed while a menu is open, which schedules the slash menu for the next tick because the slash
// lands in the document only after this keydown.

/**
 * @param {object} input
 * @param {string} input.key `KeyboardEvent.key`
 * @param {boolean} [input.wikiOpen] wiki-link suggestions are showing
 * @param {boolean} [input.slashOpen] the slash menu is showing
 * @param {boolean} [input.metaKey]
 * @param {boolean} [input.ctrlKey]
 * @param {boolean} [input.altKey]
 * @param {boolean} [input.inCodeBlock]
 * @param {boolean} [input.canOpenSlash] true when '/' stands at block start or after whitespace (not mid-word or after '/')
 * @returns {string|null} one of `close-wiki`, `wiki-step-down`, `wiki-step-up`, `wiki-select`,
 *   `close-slash`, `slash-step-down`, `slash-step-up`, `slash-execute`, `open-slash`;
 *   null when the editor should handle the key itself
 */
export function editorKeydownAction({ key, wikiOpen = false, slashOpen = false, metaKey = false, ctrlKey = false, altKey = false, inCodeBlock = false, canOpenSlash = true }) {
  if (wikiOpen) {
    if (key === 'Escape') return 'close-wiki';
    if (key === 'ArrowDown') return 'wiki-step-down';
    if (key === 'ArrowUp') return 'wiki-step-up';
    if (key === 'Enter' || key === 'Tab') return 'wiki-select';
  }

  if (slashOpen) {
    if (key === 'Escape') return 'close-slash';
    if (key === 'ArrowDown') return 'slash-step-down';
    if (key === 'ArrowUp') return 'slash-step-up';
    if (key === 'Enter' || key === 'Tab') return 'slash-execute';
  }

  if (key === '/' && !metaKey && !ctrlKey && !altKey && !inCodeBlock && canOpenSlash) return 'open-slash';
  return null;
}

/**
 * Keyup routing. While the slash menu is open every keyup re-reads the filter query from the
 * document (the character has landed by then), and Enter additionally executes the highlighted
 * command — the keydown path may have run a tick before the last characters arrived.
 *
 * @param {object} input
 * @param {string} input.key `KeyboardEvent.key`
 * @param {boolean} [input.slashOpen]
 * @returns {string|null} `slash-refresh-query`, `slash-execute`, or null when nothing should happen
 */
export function editorKeyupAction({ key, slashOpen = false }) {
  if (!slashOpen) return null;
  if (key === 'Enter') return 'slash-execute';
  return 'slash-refresh-query';
}
