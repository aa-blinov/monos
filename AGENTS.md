# Инструкции для AI-агентов (Monos)

Этот файл содержит правила и контекст для AI-агентов, работающих с Monos (Cloud-only архитектура).

## Стек

- **Cloud API (`cloud/api/`):** Node.js + Express + Drizzle ORM (PostgreSQL 16 + `pg_trgm`) + S3 (`@aws-sdk/client-s3`) + Redis (pub/sub, lock sessions, rate limit Lua) + BullMQ (`src/worker.js` для OCR, превью, напоминаний и GC)
- **Frontend (`webui/frontend/`):** Svelte 5 + Vite + Tailwind + TipTap (`cloud.html` → `dist-cloud/`)
- **Desktop (`electron/`):** тонкая Cloud-обёртка над удалённым `https://monos.blinov.monster` (без локального бэкенда)
- **Docker:** multi-stage `Dockerfile` (lean `api` и heavy `worker` с `poppler-utils`/`tesseract-ocr`), `docker-compose.dokploy.yml` (2 реплики `api`, 1 `worker`, `postgres`, `redis`, `seaweedfs`)

## Запуск

```bash
# Cloud dev-стенд (loopback-only: web 5174, API 8001, dev outbox 8002)
npm --prefix cloud/api install
npm run dev:cloud

# Frontend dev (Cloud mode)
cd webui/frontend && npm install && npm run dev
```

## Проверка кода (обязательно)

Перед коммитом:

```bash
# Shared & Electron
npm run check:shared && npm run test:shared
npm run test:electron

# Frontend
cd webui/frontend && npm test
cd webui/frontend && npm run check
cd webui/frontend && npm run build:cloud

# Cloud API & Worker (с TEST_DATABASE_URL, TEST_REDIS_URL, TEST_S3_ENDPOINT)
npm run check:cloud
npm run test:cloud
npm run test:e2e:cloud

# Документация и release-контракт
npm run test:docs
npm run test:release

# Домашний стиль (house style) — тот же чек и тот же пин, что в CI (.github/workflows/house-style.yml)
gh api "repos/aa-blinov/golden-repo/contents/scripts/housecheck.py?ref=6673454f1e903c7bb7fd0254dea3d98272156834" --jq .content | base64 -d > /tmp/housecheck.py
gh api "repos/aa-blinov/golden-repo/contents/standard.json?ref=6673454f1e903c7bb7fd0254dea3d98272156834" --jq .content | base64 -d > /tmp/standard.json
python3 /tmp/housecheck.py .
```

Проверка стиля живёт в CI отдельным workflow (`house-style`) и в локальный список не входила: с 1.23.9 она
девять коммитов подряд была красной на двух строках `note-templates.js` с пробелом после `>`, и никто этого
не видел, потому что смотрели только на `ci`. Чекер не вендорится намеренно — он тянется из
`aa-blinov/golden-repo` по пину, поэтому локальный прогон берёт его оттуда же, командой выше: пин в команде
тот же SHA, что в workflow, иначе локально зелёное расходится с CI. Отдельный workflow виден в проверках
PR своим именем `House style` — смотрите оба чека, а не только `ci`.

Тесты лежат рядом с тем, что проверяют, и запускаются по одному:

```bash
node --test webui/frontend/src/lib/foo.test.js
cd webui/frontend && node_modules/.bin/vitest run src/components/Foo.test.js
```

Проверка сохранения: на dev-стенде (`npm run dev:cloud`), а не в живом аккаунте. Скрипт, который печатает в заметку,
меняет её на всех устройствах. Открытую заметку на проде проверяй чтением, а не вводом текста.

## Структура

```
android/              # Android-приложение: WebView со сборкой фронтенда внутри, виджет, обновление
electron/             # Тонкая Cloud-обёртка Electron: окно, нативное меню, печать, offline-fallback
cloud/
  api/                # Cloud API и BullMQ worker (PostgreSQL 16 + Drizzle, Redis 7, S3)
    src/auth/         # Идентификация, сессии, коды, middleware, роуты
    src/db/           # Drizzle-схема, миграции, репозитории PostgreSQL
    src/adapters/     # S3, Redis (pub/sub, lock sessions, rate limits)
    src/jobs/         # Очереди BullMQ (OCR, превью, напоминания, GC)
    src/vault/        # Заметки, вложения, поиск, шаринг, Yjs-коллаборация, клиппер, inbound email
    src/worker.js     # Выделенный фоновый процесс worker (health :8002)
    support/          # In-memory адаптеры и dev-outbox для dev-стенда и тестов
  deploy/             # Самостоятельный Docker Compose + Caddy TLS
webui/
  frontend/           # Svelte 5 SPA (cloud.html → dist-cloud/)
    src/
      components/     # Svelte компоненты
      lib/            # Общие модули (themes.js, search.js, icons.js, vault/, cloud/)
      stores.js       # Svelte stores (состояние редактора, persisted-настройки, тема)
      themes.css      # 6 редакционных палитр Monos (Washi, Canvas, Fjord, Grove, Indigo, Clay)
shared/               # Общие правила имён, Markdown и рендера
clipper/              # Web Clipper (Manifest V3) для Monos Cloud
site/                 # Лендинг (GitHub Pages) и 8 свежих скриншотов в site/media/
scripts/              # cloud-dev.mjs, release.sh, release-android.sh, generate-app-icons.mjs, capture-site-screenshots.mjs
docs/                 # Документация и docs-freshness.test.js
```

## API эндпоинты

Полный список роутов (метод, путь, файл регистрации) — в [docs/API.md](docs/API.md). Тест
`docs/docs-freshness.test.js` проверяет, что таблица точно совпадает с регистрациями в `cloud/api/src/`.
Контракт Cloud API (`/api/cloud/*`, `/mcp`, `/p/*`, `/s/*`) описан в [docs/CLOUD-API.md](docs/CLOUD-API.md).

## Git и версионирование

1. Pre-commit хуки в репозитории: mdformat, ruff, pre-commit-hooks
2. Перед коммитом обязательно проверять `ci` и `House style` (`housecheck.py` по тому же пину, что в workflow)
3. **Релиз выкатывает всё сразу**: сервер, сайт, приложения для macOS, Windows и Linux и подписанный APK, одной датой и
   одной командой `scripts/release.sh`. Релиза «только сайт» или «только Android» не бывает: человек с телефоном и
   человек за компьютером видят одну версию. Скрипт сам ставит дату в `CHANGELOG.md`, `package.json` и lock-файл, ждёт
   `ci`, `house style` и сборки, а в конце проверяет, что файлы лежат в релизах и прод отвечает новой версией. Упал
   посередине, запусти ещё раз: сделанное он пропустит
4. Запись в `## Unreleased` появляется вместе с правкой, а не перед релизом: без неё релиз не соберётся

## Интерфейс

Внешний вид (цвета, шрифты, шкалы, кнопки) описан в [DESIGN.md](DESIGN.md), здесь то, как экраны себя ведут.

### Текст и язык

1. **Никаких «·»** между частями строки: разделять скобками или пробелом. И надпись не кончается точкой: «Откреплено»,
   а не «Откреплено.», точка читается как конец фразы, которой дальше нет
2. **Дата с временем в русской локали читается как фраза**: «Изменено 19 окт. в 21:22», а не «19 окт., 21:22», как
   выдаёт Intl. Формат живёт в `lib/date-format.js` (`interfaceDateTime`)
3. **Язык документа следует за языком интерфейса.** `document.documentElement.lang` обновляется в `App.svelte`:
   синтезатор речи читает страницу тем же голосом, каким нарисован интерфейс
4. **Надпись сохранения называет причину**: сервер отдаёт статус и код отказа, `editor.saveFailedReason(status, code)`
   превращает их в текст. Одна надпись на все отказы заставляла угадывать
5. **На карточке папка и дата обычными словами.** Капслок с разрядкой у папки и даты кричал громче заголовка

### Заметка

6. **Кнопки заметки стоят в верхней строке, у правого края, иконками, имя в подсказке.** Там же путь папки, строка
   сохранения и меню «…». Под заголовком свойства: статус, срок, теги, свои поля. Нижней панели на компьютере нет, на
   телефоне действия переезжают в неё (`cloud-mobile-footer`), и под каждым значком там короткое слово: подсказок на
   телефоне нет, а голые иконки приходится угадывать
7. **Шапка и текст это разные колонки.** Шапка держит 48rem, текст ширину из настроек, обе по центру: заголовок не
   двигается, когда меняют ширину текста
8. **Меню «…» собирает `lib/editor-footer-menu.js`**, разделителями на группы: состояние, сама заметка, файл, вид,
   корзина. Разрушающее действие не стоит вплотную к обиходному. Пункт, которому на телефоне нечего делать, убирает
   `matchMedia` в скрипте, а не класс `max-sm:hidden`: спрятанный классом пункт остаётся пунктом и для скринридера
9. **Панель форматирования открывают кнопкой или ⌥T, и идёт она по смыслу**: начертание, заголовки, списки, блоки,
   вставка. Редких инструментов на виду не больше четырёх (`MAX_VISIBLE_EXTRAS` в `EditorToolbar.svelte`), остальные
   названы словами в меню «…» панели, оно есть всегда. На телефоне отмена и повтор уходят в это меню (`narrowToolbar`),
   первыми в ряду стоят жирный и курсив. Через `order` ряд не переставлять: `fitExtras` меряет его по первому и
   последнему ребёнку
10. **Настройки вида** (размер шрифта, ширина, интервал) лежат и в панели форматирования, и в Настройках: настройка,
    доступная лишь из Настроек, до редактора не доходит. Пресет для письма это одно нажатие, а не три настройки
    (`lib/writing-preset.js`). Ширина по умолчанию `snug` (46rem, около 74 знаков): сотня знаков не мера для прозы
11. **«Только текст» (⌘⇧F) запоминается** в настройке `quietMode` (`stores.js`), а не в заметке, `Esc` возвращает
    интерфейс. На доске та же клавиша ищет по заметкам
12. **Поиск по тексту заметки (⌘F)** считает и подсвечивает prosemirror-search (`FindInNote` в
    `lib/richEditorExtensions.js`). Enter и ⇧Enter ведут по совпадениям, Esc возвращает каретку в текст

### Доска, боковая панель, палитра

13. **Строка доски закреплена**: порядок, вид (папки, группировка, колонки) и теги слева, «Выбрать», «+ Папка» и
    «+ Заметка» справа, залита только «+ Заметка». Группировка это один выбор: по папкам снимает по цветам и наоборот,
    иначе карточка попадала бы под два заголовка (`lib/board-groups.js`). На телефоне фильтры живут в `FilterSheet`, а
    создание в круглой кнопке с плюсом (`mobile-fab-create`), она предлагает заметку или папку
14. **Боковая панель**: меню аккаунта и новая заметка сверху, затем входящие, задачи, главная, закреплённые, дерево
    папок и рабочее пространство, где «Ещё» раскрывает карту, теги, избранное, вложения, шаблоны и корзину последней. На
    телефоне закреплённые показывают три строки (`PINNED_PREVIEW`), иначе папки начинались ниже сгиба
15. **Палитра команд это действия, и находятся они теми словами, которые человек набирает.** Слова для поиска лежат
    в `lib/palette-keywords.js` на обоих языках. Команды совпадают по началу слова, заметки по буквам подряд: иначе
    «глав» находил «Горячие клавиши». Когда команда не нашлась, палитра говорит об этом и показывает три частые
    (`suggestedCommands`)
16. **Имя на карте не ложится на чужую точку.** `placeLabels` в `lib/note-map.js` получает все точки и пропускает
    подпись, которая накрыла бы чужую, свою узнаёт по `dotIndex`. Карта заполняет поле: `fitView` зовут с `FIT`
17. **Корзина отвечает до нажатия «Удалить навсегда»**: где лежат заметки и что само ничего не исчезает
    (`trash.whereCloud`), у каждой заметки дата удаления

### Настройки, справка, шаблоны

18. **Настройки это экран `/settings` (`CloudSettings.svelte`), а не окно**: внешний вид, данные, MCP, аккаунт и на
    Android ещё «Приложение». Отмеченный раздел тот, что занимает экран (`lib/scroll-spy.js`), а не последний
    заголовок, перешедший черту
19. **Справка это отдельная страница (⌘/).** Тексты в `lib/help-content.js`, облачные в `cloudRu` и `cloudEn`. Строка
    справки держит меру и кегль заметки. Раздел называют его настоящим именем: ссылка на раздел, которого нет,
    отправляет человека искать его глазами. Новая клавиша идёт и в таблицу «Горячие клавиши», иначе она существует
    только для того, кто её придумал
20. **Библиотека шаблонов начинается с того, что человек пишет**: порядок задают `APPROACH_ORDER` и `FIRST_SHEETS` в
    `TemplateManager.svelte`. «Создать заметку» на карточке это жирное слово, а не ещё одна залитая кнопка

### Кнопки, фокус, движение

21. **У кнопки виден ранг, и на вид приходится одна залитая.** Ранги даёт кит (`@monos/ui`): `primary`, `danger`,
    `secondary`, `text`, `quiet`. Имён `ghost` и `outline` нет, и неизвестный вариант молча становится `primary`.
    Действие в строке списка или на карточке это `text`, у разрушающего `!text-[var(--red-text)]`. Кнопка в рамке
    никогда не берёт `px-0`: класс хозяина перебивает отступ кита, и слово встаёт вплотную к рамке
22. **Иконка с подсказкой это `IconButton` кита, имя в пропе `label`.** `$$restProps` разворачивается после, поэтому
    переданный извне `aria-label` перебивает имя молча. Текст подсказки, отличный от имени, это `tooltipText`
23. **Пара «отмена/действие» в диалоге стоит у правого края.** Диалоги, где пара занимает две равные половины
    (`ConfirmModal`, `RenameModal`, `QuickNoteSavedModal`), это другое решение: там вопрос «да или нет»
24. **Касание на телефоне не меньше 44px**, и слово под значком не вылезает за свою кнопку
25. **Кольцо фокуса цвета акцента, с отступом от кромки** (`:focus-visible` в `app.css`): кольцо того же цвета, что
    рамка, читается как вторая рамка, а полупрозрачное теряет контраст
26. **Движение одно на всё приложение и на лендинг, и берут его в двух местах.** `lib/motion.js` (`pop` для меню,
    `rise` для диалога и папки, `fade`, `collapse`, `listFlip`, `sidePanel`) и классы `motion-*` в `app.css`: своей
    длительности, кривой и keyframes в компоненте нет, `motion.test.js` на них падает. Пишут парой `in:`/`out:`, выход
    короче входа. Переход Svelte локален: внутри блока, который появился вместе с ним, он молча не играет, поэтому
    диалоги кита получают `|global` в `svelte.config.js`, а меню остаются локальными, иначе уходящая страница ждала бы
    их закрытия рядом с новой. Страница приходит по `.motion-pages`, старая уходит сразу. Ряд вкладок это `ViewTabs` со
    скользящей плашкой, а не свой набор кнопок. Играет ли движение на самом деле, проверяет
    `e2e/cloud-motion.spec.js` по `document.getAnimations()`, а не по классам в разметке
27. **Шрифты лежат в репозитории** (`public/fonts`, `src/fonts.css`): интерфейс `Manrope`, текст заметки по умолчанию
    `Golos Text`, код `JetBrains Mono`, на выбор ещё `IBM Plex Sans` и `Source Serif 4`, латиница и кириллица. Прежние
    имена переводит `currentFontName` в `lib/fonts.js`

### Приложение для компьютера

28. **Electron это обёртка над сайтом.** Страница видит только `monosWindow` и `monosDesktop`
    (`electron/cloud-preload.cjs`): ни файлов, ни терминала, ни git. Каждый IPC проверяет отправителя
    (`trustedSender`), при сбое загрузки показывается `cloud-offline.html`
29. **Нативное меню только на macOS** (`electron/menu.cjs`), подписи там же на двух языках. Акселератор съедает клавишу,
    поэтому у каждого пункта с ускорителем есть команда, которую выполняет страница (`runMenuCommand` в `App.svelte`), а
    контекстные клавиши (⌘B, ⌘F) остаются без ускорителя. Состояние меню присылает страница (`menu:state`), пункты без
    заметки серые. «Выделить всё» и «Удалить» это команды страницы, а не роли: роль выделила бы всё окно, а `delete` в
    ProseMirror молчит
30. **Правый клик в тексте открывает системное меню, в остальном меню страницы.** Меню Chromium не появляется никогда
31. **Окно помнит размер и место** (`electron/window-state.cjs`) и не оказывается за пределами экрана, которого уже нет.
    На macOS приложение живёт и без окна: команда, которой некуда идти, ждёт в `pendingMenuCommands` и открывает новое
32. **Верхняя полоса окна встроена в топбар 56px на macOS и Windows** (`electron/titlebar.cjs`, `TitleBar.svelte`, классы
    `window-*-bar` в `app.css`). На Linux остаётся рамка оконного менеджера, в браузере отступы равны `0px`
33. **Чужие адреса открывает браузер системы** (`guardContents` и `electron/link-policy.cjs`): свой адрес остаётся в окне,
    `http(s)` и `mailto` уходят наружу, остальное не открывается вовсе. Правило одно на все окна

## Ловушки кода

- **Every note write goes object first, pointer second.** The Markdown body is a new S3 object, then the metadata row is
  inserted or compare-and-swapped, so a failed write never damages the old version. A stale base answers
  `409 note_changed`, and the client offers a choice and never overwrites on its own.
- **The search index is a cache of the note, the note is the truth.** Search runs over PostgreSQL with `pg_trgm`, so it
  matches inside a word («сеть» finds «подсеть»). Nothing may exist only in the index.
- **Replicas share nothing in memory.** Two `api` processes serve one account: unlock sessions, rate limits, events and
  collaboration go through Redis, heavy work goes to BullMQ. A `Map` in a route works on the dev stand and fails in
  production half of the time.
- **Two sets of repositories.** Production uses `cloud/api/src/db/repositories/` (PostgreSQL). The dev stand and most
  tests use `cloud/api/support/` over an in-memory SQLite (`src/adapters/sqlite-*.js`). A new repository method goes into
  both, and the PostgreSQL one is only tested when `TEST_DATABASE_URL` is set.
- **Every API error is `{ detail, code }`.** Throw `CloudError(status, code, detail)` (`cloud/api/src/errors.js`). Anything
  else is logged and answered as 500 `internal_error`, without its message.
- **A portable path is checked in one place**, `cloud/api/src/vault/path.js` over `shared/filename-rules.js`. The name has
  to be valid on every system, because notes are exported as files.
- **A new kind of attachment goes into `shared/attachment-types.js`.** `isRenderableAttachment` decides what opens inline;
  everything else is a download, and an SVG gets a sandbox CSP, or a file from someone else runs inside our origin.
- **HTML made from a note goes through `cloud/api/src/vault/print.js`**, which escapes raw HTML and filters links. Do not
  add a second renderer for print or public pages.
- **Locked and end-to-end encrypted notes never reach MCP, the offline cache or the search index as text.**
- **The offline queue belongs to an account.** `lib/cloud/offline.js` drops an edit only after the server has answered. A
  401 clears the memory, shows the sign-in form and then reloads the document (`cloudSessionGate`), so a test must wait
  for that reload.
- **Android carries the built frontend inside the APK**, and its releases are tagged `android-v*`, apart from the desktop
  `v*` ones (`scripts/release-android.sh`).
- **A new file under `webui/frontend/src/lib/` needs two things:** a sibling `foo.test.js` and a line in `docs/LIB.md`.
  `docs/docs-freshness.test.js` fails without either.
- **A new route needs a row in `docs/API.md`**, with its path written as a literal in the code.
- **Two locales, no fallback.** Every string in `lib/strings.js` exists in both `en` and `ru`, a test compares the keys.
- **Theme values come from `lib/themes.js`.** Components read CSS variables and never hardcode a colour. A size is written
  `text-[length:var(--text-whisper)]`, because Tailwind reads a bare `var()` as a colour.
- **A date that becomes a file name is ISO, and a date a person reads is not.** `isoDate`/`isoMonth`/`isoStamp` in
  `lib/date-format.js` sort as text in both languages; `interfaceDateTime` and `relativeDay` are for reading.
- **A link in the text opens on Ctrl/⌘+click or Ctrl/⌘+Enter**, because a plain click places the caret. A file card
  (`FileAttachment`) is an atom, so there a plain click opens.
- **There is no Python in the application.** `pyproject.toml` only configures the pre-commit hooks.

## Style / safety rails

- **Measured bounds accepted by the user (2026-12-11).** Board/tree windowing is not implemented: paging (36 board cards, 50 tree children per page) keeps first paint flat at any vault size, and at 10,000 notes with everything paged open the board (110k DOM nodes) and tree (120k) still scroll at p95 frame ≤18ms with no frame over 100ms on the measuring machine — revisit only if larger vaults measure worse. The Vitest collect cost (~126s summed import work vs ~21s of tests, warm) is accepted as the steady state: the precompiled-kit cache makes warm runs ~14s against the ~15.8s forks baseline; a cold run pays the ~1.6s compile once. Alternatives measured and rejected are recorded at the test block in `webui/frontend/vite.config.js`.
- **A note is valid, portable Markdown at every moment.** Never trade the text for index speed, a preview or a convenience.
- **Both locales, always.** There is no fallback to English.
- **No remote assets.** The font is shipped in the repository for that reason, and no telemetry or analytics surface exists.
- **No personal notes in the repository.** Fixtures and screenshots use small synthetic notes.
- **Comments explain why, never what.**
- **A new dependency is a new thing in the shipped app.** The frontend ships to every browser and inside the APK, so weigh one before adding it.
- **The slash menu filters by what was typed after the `/`, and executing a command deletes the whole trigger.** The menu opens on a tick after the slash lands, so a fast typist is already letters past it: the trigger position is recovered by walking back from the caret (`findSlashTrigger`), and the query is re-read before Enter executes — capturing it only at open loses the race and leaves the full list with Heading 1 preselected. Typing `/tab` used to apply Heading 1 and leave the literal `/tab` in the text (only the slash itself was deleted, and only when it was the last character). No match closes the menu instead of executing the first command. The query is re-read on editor transactions (`updateSlashQuery` from `onUpdate`/`onSelectionUpdate`), not only on keyup: Cyrillic through an IME or inserted-text path changes the doc with no keyup carrying the letter, and a keyup-only filter never narrows («/таб» kept all eleven commands in the Russian interface). In the phone's all-tools menu the narrow block must not repeat a tool that already stands in `menuTools` (the quote did, twice read as two tools).
- **The kit `Button` does not forward `mouseenter`.** It forwards click/focus/blur/keydown explicitly, and its `$$restProps` spread does not carry handlers — so `on:mouseenter` on a kit `Button` silently never fires (slash menu, wiki suggestions and the command palette all had this dead hover; arrows worked, the pointer never highlighted). Hover that must sync selection lives on a wrapper element around the button. Native elements (`li`, `div`) are unaffected.
- **Dialogs portal to the end of `<body>`** (the kit `Portal` around the kit `Modal`, at every call site). Mounted where their state lives (rename in the sidebar), a dialog's H2 preceded the page H1 in the document outline; at the end of body every dialog heading follows the page heading it belongs to. Component tests must query the document for dialog content, not the render container — the node is no longer inside it.

## Where the product truth lives

`PRODUCT.md` holds it. Read it before changing the behaviour of the app, and write the change there when the behaviour changes.
