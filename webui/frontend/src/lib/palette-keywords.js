// Слова, которыми люди ищут команду, но которых нет в её названии.
//
// Палитра обещает «Запустите команду», а человек набирает «граф» или «hotkeys»: ни того,
// ни другого нет в подписях «Карта» и «Горячие клавиши», и команда пропадала из списка. Набор
// слов — данные поиска, а не текст интерфейса: он не показывается, поэтому оба языка
// лежат в одном месте и подпись ищется ими одинаково.

const keywords = {
  openBoard: 'все заметки доска главная home board all notes',
  openInbox: 'входящие уведомления inbox notifications mentions',
  openTasks: 'задачи сроки чеклист tasks due todo',
  openShared: 'общие доступ совместные shared collaborators',
  findInNote: 'найти поиск по заметке текст find in note replace',
  quickOpen: 'найти открыть поиск find open search quick switcher переход',
  continueWork: 'недавние recent продолжить вернуться',
  newNote: 'создать новую create note новая добавить',
  openSettings: 'настройки settings предпочтения preferences параметры конфигурация',
  toggleSidebar: 'панель sidebar дерево tree скрыть показать спрятать',
  openTags: 'теги tags метки ярлыки',
  openProperties: 'свойства properties таблица заметок поля fields table статус',
  openMap: 'карта map граф graph связи links',
  openCalendar: 'календарь calendar daily ежедневник дата месяц',
  openFavorites: 'избранное favorites звёзды stars закладки',
  openAttachments: 'вложения attachments картинки файлы images pdf фотографии',
  openTemplates: 'шаблоны templates заготовки',
  openSavedSearches: 'сохранённые поиски saved searches запросы фильтры',
  openTrash: 'корзина trash удалённые deleted восстановить',
  toggleTheme: 'тема theme светлая тёмная dark light режим mode',
  cycleTheme: 'тема theme цветовая палитра palette цвет цветa оформление',
  shortcuts: 'клавиши shortcuts горячие hotkeys клавиатура keyboard шпаргалка',
  openHelp: 'справка help документация docs инструкция',
};

/** Слова для поиска команды `id`; пустая строка, если таких нет. */
export function keywordsFor(id) {
  return keywords[id] ?? '';
}

/** Всё, по чему ищется пункт палитры: подпись, пояснение и слова команды. */
export function searchText(item) {
  return `${item?.label ?? ''} ${item?.detail ?? ''} ${item?.keywords ?? ''}`.toLowerCase();
}
