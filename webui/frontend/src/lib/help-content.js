/**
 * The Help's text: how to use Monos, section by section, ending with a FAQ. Each section and topic has the same
 * id in both languages, so a link or a search result points at the same place whichever language is on.
 * Bodies are Markdown, rendered by the same preview as notes. "⌘" and "⇧" are written for the Mac and the Help shows them as Ctrl and Shift elsewhere (lib/shortcut-label.js, platformKeys).
 */

const ru = [
  {
    id: 'start',
    title: 'Начало',
    summary: 'Monos Cloud хранит ваши заметки в личном облачном хранилище. Открывайте их с компьютера, планшета или телефона через один аккаунт.',
    items: [
      { id: 'first-note', title: 'Первая заметка', body: 'Пока заметок нет, на доске экран «С чего начать». Нажмите «Новая заметка» на доске, кнопку «+ Заметка» внизу на телефоне или «+ Заметка» в строке фильтров на компьютере.\n\nСохранять вручную не нужно: заметка сохраняется сама, пока вы пишете.' },
      { id: 'where-notes', title: 'Где хранятся заметки', body: 'Заметки и вложения лежат в вашем личном облачном хранилище, привязанном к аккаунту. Каждая заметка остаётся обычным Markdown с шапкой свойств.\n\nЕсли хотите забрать копию к себе, скачайте архив в **Настройки → Данные → Экспорт ZIP архива**.' },
      { id: 'layout', title: 'Как устроено окно', body: '- **Слева**: боковая панель с меню аккаунта (настройки, входящие, справка, выход), кнопкой новой заметки, быстрыми разделами («Входящие», «Задачи», «Все заметки»), закреплёнными, деревом папок и «Пространством» («Общие» и «Ещё»).\n- **В центре**: доска с карточками заметок или открытый редактор со свойствами под заголовком.\n- **В шапке заметки**: хлебные крошки папки, статус сохранения, режим разделения, панель форматирования, голос, комментарии, структура и меню «…».\n- **⌘K**: палитра команд для быстрого перехода к любому разделу и заметке.' },
    ],
  },
  {
    id: 'writing',
    title: 'Редактор',
    summary: 'Пишите как в документе: под капотом обычный Markdown, и его всегда можно открыть целиком.',
    items: [
      { id: 'formatting', title: 'Оформление и меню «/»', body: 'Наберите **/** в начале строки или после пробела, чтобы вставить заголовок, список, чек-лист, цитату, блок кода, таблицу или разделитель.\n\nЖирный: **⌘B**, курсив: **⌘I**, код в строке: **⌘E**, отменить и повторить: **⌘Z** и **⌘⇧Z**.\n\nКнопка раздельного режима вверху заметки открывает Markdown и предпросмотр рядом, а пункт «Markdown» в меню «…» показывает исходный текст целиком.' },
      { id: 'tasks', title: 'Задачи и срок', body: 'Задачи пишутся строками `- [ ]` (или через список задач на панели форматирования) и отмечаются кликом. В шапке заметки видно прогресс («X из Y задач»).\n\nСрок задаётся под заголовком заметки кнопкой «+ Срок»: вручную, быстрыми вариантами («Сегодня», «Завтра», «Через неделю») или через календарь.' },
      { id: 'links', title: 'Ссылки между заметками', body: 'Наберите `[[`, чтобы выбрать другую заметку из списка. Поддерживаются `[[Заметка]]`, `[[Заметка|подпись]]`, `[[Заметка#Заголовок]]` и `[[Папка/Заметка]]`.\n\nПри переименовании заметки ссылки на неё обновляются автоматически. Кнопка «Связанные» показывает входящие, исходящие ссылки и упоминания без ссылки.' },
      { id: 'attachments', title: 'Картинки и файлы', body: 'Нажмите кнопку вложения в панели форматирования (или внизу на телефоне), перетащите файл или вставьте картинку из буфера обмена: она загрузится в облачное хранилище и появится в тексте. Все файлы также доступны в разделе **Пространство → Ещё → Вложения**.' },
      { id: 'callouts', title: 'Выноски и свойства', body: 'Цитата с типом превращается в выноску: `> [!tip] Совет`, `> [!warning] Внимание`, `> [!danger] Важно`.\n\nПользовательские поля (статус, приоритет, ответственный) редактируются под заголовком кнопкой «+ Добавить поле» и собираются в **Пространство → Ещё → Заметки таблицей**.' },
      { id: 'tools', title: 'Фокус, структура, история, экспорт', body: '- **Только текст** (⌘⇧F) убирает панели и оставляет только страницу для письма; Esc возвращает интерфейс.\n- **Структура** открывает список заголовков для быстрого перехода.\n- **История** в меню «…» хранит прошлые версии заметки и позволяет восстановить любую из них.\n- **Печать / PDF** (⌘P) и **Экспорт** сохраняют заметку в Markdown, HTML, текст или PDF.' },
      { id: 'lock', title: 'Пароль на заметку и E2EE', body: 'В меню «…» есть пункт «Защита паролем…» (шифрование текста заметки). Для сквозного шифрования всех заметок и вложений на устройстве с ключом восстановления откройте **Настройки → Аккаунт → Сквозное шифрование (E2EE)**.\n\nНазвание заметки и папка остаются видимыми. **Забытый пароль без ключа восстановления вернуть нельзя**.' },
    ],
  },
  {
    id: 'organize',
    title: 'Порядок',
    summary: 'Папки, закрепление, избранное, цвета карточек, теги и шаблоны.',
    items: [
      { id: 'board', title: 'Доска и фильтры', body: 'Доска показывает закреплённые заметки сверху, затем недавно изменённые. Можно менять число колонок, группировать по цвету или папке и фильтровать по тегам.' },
      { id: 'pin-fav', title: 'Закреплённые и избранное', body: 'Закреплённые заметки всегда на виду сверху доски и вверху боковой панели. Избранное собирается отдельным списком в **Пространство → Ещё → Избранное**.' },
      { id: 'tags-map', title: 'Теги и карта заметок', body: 'В **Пространство → Ещё → Теги** можно найти, переименовать или удалить любой тег во всех заметках сразу.\n\n**Пространство → Ещё → Карта** рисует граф связей между заметками: нажмите на точку, чтобы открыть заметку.' },
      { id: 'templates', title: 'Шаблоны', body: 'В **Пространство → Ещё → Шаблоны** доступна библиотека готовых структур и ваши собственные шаблоны с подстановками `{{title}}`, `{{date}}`, `{{shortDate}}`, `{{time}}`.' },
      { id: 'trash', title: 'Корзина', body: 'Удалённая заметка попадает в **Пространство → Ещё → Корзина**, а внизу появляется уведомление с кнопкой «Отменить». Само ничего не исчезает: заметка удаляется окончательно только по нажатию «Удалить навсегда».' },
    ],
  },
  {
    id: 'search',
    title: 'Поиск',
    summary: 'Быстрый поиск по тексту всех заметок и мгновенный переход по названию.',
    items: [
      { id: 'search-box', title: 'Поиск и операторы', body: 'Строка поиска вверху ищет по заголовкам, папкам, тегам и тексту. Поддерживаются `tag:слово`, `path:папка`, `prop:status=done`, `is:pinned`, `is:favorite` и исключение через минус `-tag:архив`.' },
      { id: 'palette', title: 'Палитра команд и переход', body: '**⌘O** открывает быстрый переход к заметке по названию, **⌘K** открывает палитру команд с действиями, разделами и заметками. Сохранить частый запрос можно значком закладки прямо в поле поиска.' },
    ],
  },
  {
    id: 'mcp',
    title: 'MCP для AI-агентов',
    summary: 'Подключите внешнего AI-ассистента к вашему облачному хранилищу по личному токену.',
    items: [
      { id: 'setup', title: 'Как включить MCP', body: 'Откройте **Настройки → MCP** и включите «Разрешить подключения по MCP». Сервер создаст Bearer-токен и покажет его один раз: сразу скопируйте его в ваш клиент.\n\nЕсли токен потерян или скомпрометирован, выпустите новый в том же разделе. При сбросе пароля аккаунта MCP-токен отключается автоматически.' },
      { id: 'limits', title: 'Границы доступа', body: 'Токен работает только с вашими обычными заметками (поиск, чтение, создание, правка, перенос в корзину, дерево папок, обратные ссылки). Защищённые паролем заметки всегда недоступны для MCP.' },
    ],
  },
  {
    id: 'settings',
    title: 'Настройки и данные',
    items: [
      { id: 'look', title: 'Внешний вид', body: 'В **Настройки → Внешний вид** выбираются язык (русский и английский), светлая/тёмная/системная тема, цветовая палитра (Бумага, Холст, Фьорд, Лес, Индиго, Глина), шрифт, размер интерфейса и ширина текста.' },
      { id: 'transfer', title: 'Экспорт и импорт (ZIP, Joplin, Evernote)', body: '**Настройки → Данные** позволяет скачать полное хранилище одним ZIP-архивом с манифестом `monos-transfer.json`, выгрузить отдельную папку в ZIP или импортировать архивы Monos `.zip`, Joplin `.jex`, Evernote `.enex` и обычные Markdown-архивы с предпросмотром перед записью.' },
      { id: 'account', title: 'Аккаунт и приглашения', body: 'Доступ в Monos Cloud работает по приглашениям. Владелец хранилища может отправить приглашение по электронной почте прямо в **Настройки → Аккаунт** или через меню аккаунта в правом верхнем углу.' },
      { id: 'shortcuts', title: 'Горячие клавиши', body: 'На компьютере работают основные сочетания (на телефоне те же действия доступны в меню и панелях).\n\n**Везде**\n\n| Клавиши | Действие |\n| --- | --- |\n| `⌘K` | палитра команд |\n| `⌘O` | перейти к заметке по названию |\n| `⌘N`, `⌥N` или `C` | новая заметка |\n| `⌘B` или `[` | скрыть или показать боковую панель |\n| `⌘,` | настройки |\n| `G` затем `H` | перейти на главную доску |\n| `G` затем `I` | перейти во входящие |\n| `G` затем `T` | перейти к задачам |\n| `G` затем `S` | перейти в настройки |\n| `⌘/` | справка |\n| `?` | эта таблица клавиш |\n| `Esc` | закрыть меню, окно или выйти из режима «только текст» |\n\n**На доске**\n\n| Клавиши | Действие |\n| --- | --- |\n| `/` или `⌘⇧F` | поиск по заметкам |\n\n**В заметке**\n\n| Клавиши | Действие |\n| --- | --- |\n| `⌘S` | сохранить сейчас |\n| `⌘⇧F` | режим «только текст» |\n| `⌥M` | начать или завершить голосовой ввод |\n| `⌥L` | переключить язык диктовки |\n| `⌥S` | режим пополам: Markdown и просмотр рядом |\n| `⌥T` | показать или скрыть панель форматирования |\n| `⌥O` | показать или скрыть структуру |\n| `⌥C` | показать или скрыть комментарии |\n| `⌘F` | найти по тексту заметки |\n| `⌘H` | найти и заменить в заметке |\n| `⌘P` | печать или сохранить как PDF |\n| `⌥1`…`⌥9` | переключиться между вкладками заметок |\n| `Enter`, `⇧Enter` | следующее и предыдущее совпадение |\n| `⌘Z`, `⌘⇧Z` | отменить, повторить |\n| `⌘B`, `⌘I`, `⌘E` | жирный, курсив, код в строке |\n| `/` в начале строки | меню блоков |\n| `[[` | подсказки для ссылки на заметку |\n| `⌘Enter` или `⌘-клик` | открыть ссылку |' },
    ],
  },
  {
    id: 'faq',
    title: 'Вопросы и ответы',
    items: [
      { id: 'account', title: 'Нужен ли аккаунт?', body: 'Да: Monos Cloud хранит заметки отдельно для каждого пользователя по приглашению. Приглашение даёт владелец сервера, а свой сервер можно поднять из открытого кода Monos.' },
      { id: 'transfer', title: 'Как перенести заметки с компьютера?', body: 'Соберите папку с файлами Markdown и вложениями в ZIP и импортируйте архив в **Настройки → Данные → Импорт ZIP архива**. Перед записью покажется предпросмотр.' },
      { id: 'forgot-password', title: 'Забыл пароль от заметки', body: 'Восстановить пароль от отдельной заметки нельзя: без него расшифровать текст невозможно. Для заметок со сквозным шифрованием (E2EE) используйте ключ восстановления, выданный при включении шифрования. Проверьте «Историю», если раньше заметка сохранялась без шифра.' },
      { id: 'phone-app', title: 'Удобно ли с телефона?', body: 'Да: интерфейс адаптирован под iPhone и Android, а страницу можно добавить на экран «Домой» через меню браузера.' },
      { id: 'pin-or-favorite', title: 'Чем закреплённые отличаются от избранного?', body: 'Закреплённые всегда стоят первыми на доске и в боковой панели. Избранное собрано отдельным списком в **Пространство → Ещё → Избранное**.' },
    ],
  },
];

const en = [
  {
    id: 'start',
    title: 'Getting started',
    summary: 'Monos Cloud keeps your notes in your personal cloud vault. Open them on desktop, tablet, or phone with one account.',
    items: [
      { id: 'first-note', title: 'First note', body: 'When the vault is empty, the board shows a starting screen. Press "New note" on the board, the "+ Note" button at the bottom on phones, or "+ Note" in the desktop toolbar.\n\nNo manual saving is needed: notes save automatically as you write.' },
      { id: 'where-notes', title: 'Where notes live', body: 'Notes and attachments live in your personal cloud vault tied to your account. Every note stays plain Markdown with frontmatter properties.\n\nTo keep a copy of your own, export an archive from **Settings → Data → Export ZIP archive**.' },
      { id: 'layout', title: 'Around the window', body: '- **Left**: sidebar with the account menu (settings, inbox, help, log out), new note button, quick links (Inbox, Tasks, All notes), pinned notes, folder tree, and Workspace (Shared and More). **⌘B** or **[** toggles it.\n- **Center**: the note board or the open editor with inline properties under the title.\n- **Note header**: folder breadcrumb, save status, split view, formatting bar, voice, comments, outline, and the "…" menu.\n- **⌘K**: command palette to jump to any screen or note.' },
    ],
  },
  {
    id: 'writing',
    title: 'Editor',
    summary: 'Write as in a calm document editor: plain Markdown sits underneath and stays one click away.',
    items: [
      { id: 'formatting', title: 'Formatting and "/" menu', body: 'Type **/** at the start of a line or after a space to insert headings, lists, checklists, quotes, code blocks, tables, or dividers.\n\nBold: **⌘B**, italic: **⌘I**, inline code: **⌘E**, undo and redo: **⌘Z** and **⌘⇧Z**.\n\nThe split view button at the top opens Markdown and preview side by side; "Markdown" in the "…" menu opens the full source.' },
      { id: 'tasks', title: 'Tasks and due dates', body: 'Write tasks as `- [ ]` (or use the checklist button in the formatting bar) and check them off with a click. The note header shows progress ("X of Y tasks").\n\nSet a due date under the title with "+ Due": type a date, pick a quick button ("Today", "Tomorrow", "In a week"), or open the calendar.' },
      { id: 'links', title: 'Links between notes', body: 'Type `[[` to search note titles. Supports `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, and `[[Folder/Note]]`.\n\nRenaming a note updates links to it automatically. The "Related" button shows backlinks, outgoing links, and unlinked mentions.' },
      { id: 'attachments', title: 'Images and files', body: 'Press the attach button in the formatting bar (or at the bottom on phones), drop a file, or paste an image from the clipboard to upload it into your cloud vault and embed it in the note. All files are listed under **Workspace → More → Attachments**.' },
      { id: 'callouts', title: 'Callouts and properties', body: 'Quotes with a type render as callouts: `> [!tip] Tip`, `> [!warning] Warning`, `> [!danger] Important`.\n\nCustom properties (status, priority, owner) live under "+ Add field" below the title and appear in **Workspace → More → Notes table**.' },
      { id: 'tools', title: 'Focus, outline, history, export', body: '- **Text only** (⌘⇧F) hides all chrome and leaves only the writing column; Esc brings the interface back.\n- **Outline** lists headings for quick navigation.\n- **History** in the "…" menu keeps earlier versions and lets you restore any of them.\n- **Print / PDF** (⌘P) and **Export** save the note as Markdown, HTML, plain text, or PDF.' },
      { id: 'lock', title: 'Password-protected notes and E2EE', body: 'Open the "…" menu and pick "Password protection…" to encrypt a single note\'s text. For client-side end-to-end encryption across notes and attachments with a recovery key, open **Settings → Account → End-to-end encryption (E2EE)**.\n\nNote title and folder stay visible. **A forgotten passphrase without a recovery key cannot be recovered**.' },
    ],
  },
  {
    id: 'organize',
    title: 'Organizing',
    summary: 'Folders, pins, favorites, note colors, tags, and templates.',
    items: [
      { id: 'board', title: 'Board and filters', body: 'The board shows pinned notes first, then recently updated notes. Switch column count, group by color or folder, and filter by tags.' },
      { id: 'pin-fav', title: 'Pinned and favorites', body: 'Pinned notes stay at the top of the board and sidebar. Favorites live in their own list under **Workspace → More → Favorites**.' },
      { id: 'tags-map', title: 'Tags and note map', body: 'Under **Workspace → More → Tags**, find, rename, or remove any tag across all notes at once.\n\n**Workspace → More → Map** draws the link graph between your notes; click a node to open it.' },
      { id: 'templates', title: 'Templates', body: '**Workspace → More → Templates** holds built-in structures and your custom templates with `{{title}}`, `{{date}}`, `{{shortDate}}`, and `{{time}}` placeholders.' },
      { id: 'trash', title: 'Trash', body: 'Deleted notes move to **Workspace → More → Trash**, with an Undo toast right after deletion. Nothing expires automatically: a note leaves only when you press "Delete forever".' },
    ],
  },
  {
    id: 'search',
    title: 'Search',
    summary: 'Full-text search across notes plus fast jump-to-title navigation.',
    items: [
      { id: 'search-box', title: 'Search and operators', body: 'The top search field matches titles, folders, tags, and bodies. Supports `tag:word`, `path:folder`, `prop:status=done`, `is:pinned`, `is:favorite`, and negation like `-tag:archive`.' },
      { id: 'palette', title: 'Command palette and quick open', body: '**⌘O** jumps straight to a note by title; **⌘K** opens the command palette for actions, views, and notes. Save a query with the bookmark icon inside the search field.' },
    ],
  },
  {
    id: 'mcp',
    title: 'MCP for AI agents',
    summary: 'Connect an external AI assistant to your cloud vault with a personal token.',
    items: [
      { id: 'setup', title: 'How to enable MCP', body: 'Open **Settings → MCP** and enable "Allow MCP connections". The server generates a Bearer token and shows it once: copy it into your client right away.\n\nIf a token is lost or exposed, rotate it in the same section. Password recovery automatically disables the MCP token.' },
      { id: 'limits', title: 'Access boundaries', body: 'The token covers ordinary notes only (search, read, create, update, recoverable trash, folder tree, backlinks). Password-protected notes are always refused by MCP.' },
    ],
  },
  {
    id: 'settings',
    title: 'Settings and data',
    items: [
      { id: 'look', title: 'Appearance', body: 'Under **Settings → Appearance**, pick the interface language (English or Russian), mode (system, light, dark), palette (Washi, Canvas, Fjord, Grove, Indigo, Clay), font, interface size, and reading width.' },
      { id: 'transfer', title: 'Export and import (ZIP, Joplin, Evernote)', body: '**Settings → Data** lets you download your vault as a ZIP with a `monos-transfer.json` manifest, export a single folder to ZIP, or import Monos `.zip`, Joplin `.jex`, Evernote `.enex`, and plain Markdown ZIP archives with a preview before writing.' },
      { id: 'account', title: 'Account and invites', body: 'Monos Cloud is invite-only. The vault owner can invite someone by email from **Settings → Account** or from the account menu in the top-right corner.' },
      { id: 'shortcuts', title: 'Keyboard shortcuts', body: 'Main keyboard shortcuts on desktop (on a phone the same actions live in menus and panels).\n\n**Everywhere**\n\n| Keys | Action |\n| --- | --- |\n| `⌘K` | command palette |\n| `⌘O` | jump to a note by title |\n| `⌘N`, `⌥N` or `C` | new note |\n| `⌘B` or `[` | hide or show the sidebar |\n| `⌘,` | settings |\n| `G` then `H` | go to Home board |\n| `G` then `I` | go to Inbox |\n| `G` then `T` | go to Tasks |\n| `G` then `S` | go to Settings |\n| `⌘/` | help |\n| `?` | this shortcuts table |\n| `Esc` | close a menu, modal, or exit text-only mode |\n\n**On the board**\n\n| Keys | Action |\n| --- | --- |\n| `/` or `⌘⇧F` | search notes |\n\n**In a note**\n\n| Keys | Action |\n| --- | --- |\n| `⌘S` | save now |\n| `⌘⇧F` | text-only mode |\n| `⌥M` | start or finish voice input |\n| `⌥L` | switch dictation language |\n| `⌥S` | split mode: Markdown and preview side by side |\n| `⌥T` | show or hide formatting toolbar |\n| `⌥O` | show or hide outline |\n| `⌥C` | show or hide comments |\n| `⌘F` | find inside the note |\n| `⌘H` | find and replace inside the note |\n| `⌘P` | print or save as PDF |\n| `⌥1`…`⌥9` | switch between open note tabs |\n| `Enter`, `⇧Enter` | next and previous match |\n| `⌘Z`, `⌘⇧Z` | undo, redo |\n| `⌘B`, `⌘I`, `⌘E` | bold, italic, inline code |\n| `/` at start of line | block menu |\n| `[[` | note link suggestions |\n| `⌘Enter` or `⌘-click` | follow a link |' },
    ],
  },
  {
    id: 'faq',
    title: 'FAQ',
    items: [
      { id: 'account', title: 'Do I need an account?', body: 'Yes: Monos Cloud isolates each user\'s notes behind an invite-only account. The owner of the server sends the invitation, and you can run a server of your own from the Monos source.' },
      { id: 'transfer', title: 'How do I bring notes from my computer?', body: 'Pack the folder of Markdown files and attachments into a ZIP, then import it under **Settings → Data → Import ZIP archive**. A preview appears before anything is written.' },
      { id: 'forgot-password', title: 'I forgot a note passphrase', body: 'A note passphrase cannot be recovered without it. For E2EE notes, use the recovery key saved when encryption was enabled. Check History if an unlocked version was saved earlier.' },
      { id: 'phone-app', title: 'Does it work well on a phone?', body: 'Yes: the interface adapts to iPhone and Android and can be added to the Home Screen from the browser menu.' },
      { id: 'pin-or-favorite', title: 'How is pinned different from favorite?', body: 'Pinned notes stay first on the board and sidebar. Favorites live in their own list under **Workspace → More → Favorites**.' },
    ],
  },
];

/** The Help in the given language; anything but Russian reads English. */
export function helpSections(locale) {
  return locale === 'ru' ? ru : en;
}
