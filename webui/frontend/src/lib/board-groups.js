/**
 * Доска по папкам: заметки одного проекта стоят под своим заголовком, и папка с заметками читается как раздел работы,
 * а не как мелкая подпись на карточке. Порядок папок — по названию, заметки без папки идут последними.
 *
 * Функция ничего не знает о Svelte: ей дают записи и два слова (для папки без имени и для счётчика), поэтому проверка
 * не поднимает компонент.
 *
 * @typedef {{ path?: string, category?: string }} NoteLike
 * @typedef {{ id: string, color: null, label: string, notes: NoteLike[], showHeading: boolean }} FolderGroup
 */

/**
 * Папка заметки — её место в папке заметок: `notes/Работа/План.md` лежит в «Работа», а `notes/Идеи.md` — без папки.
 *
 * @param {NoteLike} note
 */
export function folderOfNote(note) {
  const path = String(note?.path || '').replace(/^notes\//, '');
  const parts = path.split('/').filter(Boolean);
  // The last part is the file itself; everything before it is where the note lives.
  return parts.length > 1 ? parts.slice(0, -1).join('/') : '';
}

/**
 * Разложить заметки по папкам. Папки идут по названию, чтобы порядок не зависел от того, что изменили последним;
 * заметки внутри — в том порядке, в каком их дали (доска уже отсортирована).
 *
 * @param {NoteLike[]} notes
 * @param {{ noFolder: string }} labels
 * @returns {FolderGroup[]}
 */
export function groupNotesByFolder(notes, labels, formatTop = (name) => name) {
  /** @type {Map<string, FolderGroup>} */
  const groups = new Map();
  for (const note of notes || []) {
    const folder = folderOfNote(note);
    if (!groups.has(folder)) {
      const displayLabel = folder
        ? folder.split('/').map((seg, idx) => (idx === 0 ? formatTop(seg) : seg)).join('/')
        : labels.noFolder;
      groups.set(folder, {
        id: folder || 'no-folder',
        color: null,
        // A folder can be a path ("Работа/Клиенты"): the whole path names it, not only its last part.
        label: displayLabel,
        notes: [],
        showHeading: true,
      });
    }
    // @ts-ignore — the group exists by now.
    groups.get(folder).notes.push(note);
  }

  return [...groups.values()].sort((a, b) => {
    // Notes with no folder close the board: they are the loose ones, not a project.
    const aEmpty = a.id === 'no-folder';
    const bEmpty = b.id === 'no-folder';
    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
    return a.label.localeCompare(b.label, 'ru');
  });
}

/**
 * Normalize a portable folder path for board browsing: strip leading `notes/`,
 * trim slashes, collapse duplicate slashes, and reject traversal segments.
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeBoardFolder(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^notes\/?/, '')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.some((part) => part === '..' || part === '.')) return '';
  return parts.join('/');
}

/**
 * Return the parent folder path of a normalized portable folder path.
 *
 * @param {string} folderPath
 * @returns {string}
 */
export function parentBoardFolder(folderPath) {
  const clean = normalizeBoardFolder(folderPath);
  if (!clean) return '';
  const parts = clean.split('/');
  return parts.length <= 1 ? '' : parts.slice(0, -1).join('/');
}

/**
 * Build clickable breadcrumb segments for a folder path.
 *
 * @param {string} folderPath
 * @param {(name: string) => string} [formatTop]
 * @returns {Array<{ path: string, name: string }>}
 */
export function folderBreadcrumbs(folderPath, formatTop = (name) => name) {
  const clean = normalizeBoardFolder(folderPath);
  if (!clean) return [];
  const parts = clean.split('/');
  return parts.map((segment, index) => ({
    path: parts.slice(0, index + 1).join('/'),
    name: index === 0 ? formatTop(segment) : segment,
  }));
}

/**
 * Check whether the loaded tree root contains at least one folder.
 *
 * @param {object | null | undefined} treeRoot
 * @returns {boolean}
 */
export function hasAnyFolders(treeRoot) {
  return Boolean(treeRoot?.children?.some((child) => Boolean(child?.is_dir)));
}

function noteLabelOf(node) {
  const title = node?.metadata?.title;
  if (typeof title === 'string' && title.trim()) return title.trim();
  return String(node?.name || '').replace(/\.md$/i, '');
}

function countTreeFolder(node) {
  let subfolderCount = 0;
  let noteCount = 0;
  for (const child of node?.children || []) {
    if (child?.is_dir) {
      subfolderCount += 1;
      noteCount += countTreeFolder(child).noteCount;
    } else {
      noteCount += 1;
    }
  }
  return { subfolderCount, noteCount };
}

function collectPreviewNames(node, limit = 3) {
  const directFolders = [];
  const directNotes = [];
  const nestedNotes = [];
  for (const child of node?.children || []) {
    if (child?.is_dir) {
      directFolders.push(String(child.name || ''));
    } else {
      directNotes.push(noteLabelOf(child));
    }
  }
  const combined = [...directFolders.filter(Boolean), ...directNotes.filter(Boolean)];
  if (combined.length >= limit) return combined.slice(0, limit);
  const walkNested = (folderNode) => {
    for (const child of folderNode?.children || []) {
      if (nestedNotes.length + combined.length >= limit) return;
      if (child?.is_dir) walkNested(child);
      else {
        const label = noteLabelOf(child);
        if (label) nestedNotes.push(label);
      }
    }
  };
  for (const child of node?.children || []) {
    if (child?.is_dir) walkNested(child);
  }
  return [...combined, ...nestedNotes].slice(0, limit);
}

/**
 * Find the folder node at `currentFolder` and build board folder cards for its direct subfolders.
 *
 * @param {object | null | undefined} treeRoot
 * @param {string} [currentFolder]
 * @param {(name: string) => string} [formatTop]
 * @returns {{ exists: boolean, folders: Array<{ path: string, fullPath: string, name: string, icon: string | null, color: string | null, subfolderCount: number, noteCount: number, previewItems: string[] }> }}
 */
export function boardFoldersAt(treeRoot, currentFolder = '', formatTop = (name) => name) {
  if (!treeRoot || typeof treeRoot !== 'object') return { exists: false, folders: [] };
  const clean = normalizeBoardFolder(currentFolder);
  let target = treeRoot;
  if (clean) {
    for (const segment of clean.split('/')) {
      const next = (target?.children || []).find((child) => Boolean(child?.is_dir) && child.name === segment);
      if (!next) return { exists: false, folders: [] };
      target = next;
    }
  }
  const folders = (target?.children || [])
    .filter((child) => Boolean(child?.is_dir))
    .map((child) => {
      const path = clean ? `${clean}/${child.name}` : String(child.name || '');
      const { subfolderCount, noteCount } = countTreeFolder(child);
      return {
        path,
        fullPath: `notes/${path}`,
        name: clean === '' ? formatTop(child.name) : child.name,
        icon: child.icon || null,
        color: child.color || null,
        subfolderCount,
        noteCount,
        previewItems: collectPreviewNames(child, 3),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  return { exists: true, folders };
}
