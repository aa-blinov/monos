// The note footer's «…» menu lifted out of Editor.svelte: which items exist, in which groups, and
// under what conditions (buildFooterMenuItems), what picking one does (runFooterMenuPick), and the
// save line beside it (saveLineText / saveLineIsError). The menu is split into groups — state, the
// note itself, file, view — with a separator between them: thirteen items in one sheet put «Pin»
// next to «Copy path», and «Trash» stood out only by its red colour. On a phone the file group keeps
// only the items that have a destination there (no Finder, no disk path to paste into). Icons,
// labels and the picked item's actions arrive as arguments, so all of it tests headlessly; the
// editor performs the actions, which keep living with the state they touch.

/**
 * @param {object} options
 * @param {object} options.text editor strings (`$localizedText.editor`)
 * @param {string} options.propertiesTitle fields label (`$localizedText.properties.title`)
 * @param {string} options.terminalLabel terminal label (`$localizedText.terminal.open`)
 * @param {string} options.askAgentLabel ask-agent label (`$localizedText.terminal.askAboutNote`)
 * @param {object} options.icons icon components by name (Pin, Star, SlidersHorizontal, Palette,
 *   Lock, History, Download, FileText, Copy, FolderOpen, Link2, TerminalSquare, AgentIcon, Focus, Trash2)
 * @param {boolean} [options.pinned]
 * @param {boolean} [options.favorite]
 * @param {boolean} [options.locked] a locked note has no favorite and no agent item
 * @param {boolean} [options.inConflict] history waits until the conflict is resolved
 * @param {boolean} [options.hasPath] a file-backed note exists to point at
 * @param {boolean} [options.rawMode]
 * @param {boolean} [options.splitMode]
 * @param {boolean} [options.focusMode]
 * @param {boolean} [options.phone] below `sm`, where copy-path and reveal have no destination
 * @param {boolean} [options.canReveal] the desktop shell is present (`window.monosMenu.reveal`)
 * @param {number} [options.relatedCount]
 * @param {boolean} [options.hasTerminal] the desktop shell is present (`terminalBridge`)
 * @param {*} [options.agentCommand] current agent preset, handed to the agent icon
 */
export function buildFooterMenuItems({
  text,
  propertiesTitle,
  terminalLabel,
  askAgentLabel,
  icons: {
    Pin,
    Star,
    SlidersHorizontal,
    Palette,
    Lock,
    Share2,
    History,
    Download,
    FileText,
    Columns2,
    Copy,
    FolderOpen,
    Link2,
    TerminalSquare,
    AgentIcon,
    Focus,
    Trash2,
  },
  pinned = false,
  favorite = false,
  locked = false,
  inConflict = false,
  hasPath = false,
  rawMode = false,
  splitMode = false,
  focusMode = false,
  phone = false,
  cloudMode = false,
  canReveal = false,
  relatedCount = 0,
  hasTerminal = false,
  agentCommand,
}) {
  return [
    { value: 'pin', label: pinned ? text.pinUnpin : text.pinDo, icon: Pin, iconProps: { fill: pinned ? 'currentColor' : 'none' }, class: cloudMode ? '' : 'sm:hidden', testid: 'menu-pin' },
    !locked
      ? { value: 'favorite', label: favorite ? text.favoriteRemove : text.favoriteAdd, icon: Star, iconProps: { fill: favorite ? 'currentColor' : 'none' }, testid: 'menu-favorite' }
      : null,
    cloudMode && !locked && hasPath && Share2
      ? { value: 'share', label: text.shareNote || 'Share link', icon: Share2, testid: 'menu-share' }
      : null,
    { separator: true, value: 'sep-state' },
    // The note itself: its fields, its colour, its lock. In Cloud mode fields and related already
    // live directly in the properties table under the title, so they are omitted here.
    !cloudMode
      ? { value: 'fields', label: propertiesTitle, icon: SlidersHorizontal, testid: 'menu-fields' }
      : null,
    { value: 'color', label: text.noteColor, icon: Palette, testid: 'toggle-note-color' },
    { value: 'lock', label: text.lockMenu, icon: Lock, testid: 'menu-lock' },
    { separator: true, value: 'sep-note' },
    hasPath && !inConflict
      ? { value: 'history', label: text.history, icon: History, testid: 'menu-history' }
      : null,
    { value: 'export', label: text.exportLabel, icon: Download, testid: 'menu-export' },
    // The file itself has its own view, away from the reading mode: «Show file» is for seeing the exact
    // bytes, while «Text only» is a quiet place to read. They are not two names for the same choice.
    { value: 'raw', label: rawMode ? text.richMode : text.rawMode, icon: FileText, testid: 'toggle-raw-mode' },
    cloudMode && hasPath && !inConflict && !locked && !phone && Columns2
      ? { value: 'split', label: splitMode ? text.richMode : (text.splitMode || 'Split view'), icon: Columns2, testid: 'toggle-split-mode' }
      : null,
    // The file itself: a person who wants to open the note in vim, or to check it with `cat`, asks
    // where it is. A phone has no Finder and nothing to paste a disk path into, so these two stay
    // on the computer.
    hasPath && !phone
      ? { value: 'copy-path', label: cloudMode && text.copyNotePath ? text.copyNotePath : text.copyFilePath, icon: Copy, testid: 'menu-copy-path' }
      : null,
    hasPath && !phone && canReveal
      ? { value: 'reveal-file', label: text.showFileInFinder, icon: FolderOpen, testid: 'menu-reveal-file' }
      : null,
    !cloudMode && relatedCount > 0
      ? { value: 'related', label: text.localNavigation, icon: Link2, testid: 'menu-related' }
      : null,
    // The terminal stays wherever the shell is: a narrowed desktop window still runs commands, and
    // the footer's own button gives way to this menu below `sm`.
    hasTerminal
      ? { value: 'terminal', label: terminalLabel, icon: TerminalSquare, testid: 'menu-terminal' }
      : null,
    hasTerminal && hasPath && !locked
      ? { value: 'agent', label: askAgentLabel, icon: AgentIcon, iconProps: { agent: agentCommand }, testid: 'menu-ask-agent' }
      : null,
    { separator: true, value: 'sep-file' },
    { value: 'focus', label: focusMode ? text.focusOff : text.focusOn, icon: Focus, testid: 'toggle-focus-mode' },
    { separator: true, value: 'sep-view' },
    { value: 'trash', label: text.moveToTrash, icon: Trash2, danger: true, testid: 'menu-trash' },
  ].filter(Boolean);
}

/**
 * What picking a menu item means, as data. Three picks open a panel anchored on the «…» button
 * itself (the panel then lives inside the menu's own node, and the anchor is what an outside press
 * is judged against); the rest are plain actions. Unknown values (separators are never picked)
 * route nowhere.
 *
 * @returns {{type: string, panel?: string, anchor?: string}|null}
 */
export function pickFooterMenuAction(value) {
  switch (value) {
    case 'pin': return { type: 'pin' };
    case 'favorite': return { type: 'favorite' };
    case 'terminal': return { type: 'terminal' };
    case 'agent': return { type: 'agent' };
    case 'lock': return { type: 'panel', panel: 'lock', anchor: 'lock' };
    case 'share': return { type: 'panel', panel: 'share', anchor: 'share' };
    case 'fields': return { type: 'panel', panel: 'properties', anchor: 'properties' };
    case 'export': return { type: 'panel', panel: 'export', anchor: 'export' };
    case 'related': return { type: 'panel', panel: 'related' };
    case 'color': return { type: 'panel', panel: 'color', anchor: 'color' };
    case 'focus': return { type: 'focus' };
    case 'raw': return { type: 'raw' };
    case 'split': return { type: 'split' };
    case 'history': return { type: 'history' };
    case 'copy-path': return { type: 'copy-path' };
    case 'reveal-file': return { type: 'reveal-file' };
    case 'trash': return { type: 'trash' };
    default: return null;
  }
}

/**
 * Runs a picked menu item against the editor's actions. The menu closes first, whatever was picked
 * (an unknown value closes it and does nothing else, as the inline version did). Order inside a
 * pick matters twice: an anchored panel is anchored before it opens, and switching to raw text
 * flushes the editor's Markdown before the mode changes, or the last keystrokes never reach the file.
 *
 * @param {string} value the picked item's value
 * @param {object} actions the editor's actions, by name
 * @returns {{type: string}|null} the routed action, or null for an unknown value
 */
export function runFooterMenuPick(value, actions) {
  actions.closeMenu();
  const pick = pickFooterMenuAction(value);
  if (!pick) return null;
  switch (pick.type) {
    case 'pin': actions.togglePinned(); break;
    case 'favorite': actions.toggleFavorite(); break;
    case 'terminal': actions.toggleTerminal(); break;
    case 'agent': actions.askAgent(); break;
    case 'panel':
      if (pick.anchor) actions.anchorPanel(pick.anchor);
      actions.togglePanel(pick.panel);
      break;
    case 'focus': actions.toggleFocus(); break;
    case 'raw': actions.flushEditor(); actions.toggleRaw(); break;
    case 'split': actions.flushEditor(); actions.toggleSplit?.(); break;
    case 'history': actions.showHistory(); break;
    case 'copy-path': actions.copyPath(); break;
    case 'reveal-file': actions.revealFile(); break;
    case 'trash': actions.trash(); break;
  }
  return pick;
}

/** Whether the save line reports a failure: anything said that is neither «saving» nor «saved» nor «saved offline». */
export function saveLineIsError(message, { saving, saved, savedOffline }) {
  return Boolean(message) && message !== saving && message !== saved && !(savedOffline && message === savedOffline);
}

/**
 * The save line's text: an explicit message wins (saving, saved, or a failure named plainly);
 * otherwise the state — saving now, not yet saved, or when the text last reached the file.
 */
export function saveLineText({ message, savingNow, dirty, savedClock, savingLabel, notSavedLabel }) {
  if (message) return message;
  if (savingNow) return savingLabel;
  if (dirty) return notSavedLabel;
  return savedClock;
}
