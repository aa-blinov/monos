// Слова, которыми люди ищут команду, но которых нет в её названии.
//
// Палитра обещает «Запустите команду», а человек набирает «коммит» или «git»: ни того,
// ни другого нет в подписи «Синхронизировать», и команда пропадала из списка. Набор
// слов — данные поиска, а не текст интерфейса: он не показывается, поэтому оба языка
// лежат в одном месте и подпись ищется ими одинаково.

const keywords = {
  quickOpen: 'найти открыть поиск find open search quick switcher переход',
  continueWork: 'недавние recent продолжить вернуться',
  newNote: 'создать новую create note новая добавить',
  openSettings: 'настройки settings предпочтения preferences параметры конфигурация',
  syncNow: 'синхронизация sync git коммит commit пуш push pull отправить получить репозиторий repository',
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
  openTerminal: 'терминал terminal консоль shell командная строка агент',
  launchAgent: 'агент agent claude запустить start',
  revealFolder: 'папка folder finder показать открыть путь path каталог',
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
