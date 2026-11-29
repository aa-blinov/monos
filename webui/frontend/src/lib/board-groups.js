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
export function groupNotesByFolder(notes, labels) {
  /** @type {Map<string, FolderGroup>} */
  const groups = new Map();
  for (const note of notes || []) {
    const folder = folderOfNote(note);
    if (!groups.has(folder)) {
      groups.set(folder, {
        id: folder || 'no-folder',
        color: null,
        // A folder can be a path ("Работа/Клиенты"): the whole path names it, not only its last part.
        label: folder || labels.noFolder,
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
