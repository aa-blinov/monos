(function () {
  'use strict';

  var VALID_THEMES = ['washi', 'canvas', 'fjord', 'grove', 'indigo', 'clay'];
  var VALID_MODES = ['light', 'dark', 'system'];
  var META_LIGHT = {
    washi: '#fbf8f1',
    canvas: '#fafbfc',
    fjord: '#f4f6f9',
    grove: '#f6f8f2',
    indigo: '#f8f7fc',
    clay: '#fbf6f3',
  };
  var META_DARK = {
    washi: '#1e1c1a',
    canvas: '#13161b',
    fjord: '#1b222c',
    grove: '#16201c',
    indigo: '#191826',
    clay: '#211a1b',
  };

  var COPY = {
    en: {
      pageTitle: 'Monos Cloud — a calm cloud space for notes that stay yours',
      skip: 'Skip to content',
      brandAria: 'Monos, back to the top',
      navAria: 'Sections',
      navFeatures: 'Features',
      navThemes: 'Themes',
      navDeploy: 'Self-host',
      langAria: 'Language',
      modeToggleAria: 'Toggle color mode',
      modeAria: 'Color mode',
      headerCta: 'Open Monos',
      eyebrowLicense: 'Open source MIT',
      heroTitle: 'A calm cloud space for notes that stay yours',
      heroLede: 'Write in Markdown, co-edit in real time, publish whole sections, and search inside PDFs on your own PostgreSQL, Redis, and S3 stack.',
      heroPrimary: 'Open Monos Cloud',
      heroSecondary: 'Self-host with Docker',
      heroFine: 'Free under MIT license (browser PWA, Docker Compose, thin desktop app)',
      wsAria: 'Interactive Monos workspace preview',
      wsSidebarAria: 'Sample folders',
      wsMobileTabsAria: 'Sample notes',
      wsOpenLaunchAria: 'Open Launch Plan',
      wsInbox: 'Inbox',
      wsTasks: 'Tasks',
      wsAllNotes: 'All notes',
      wsSections: 'Sections',
      wsFolderProduct: 'Product',
      wsFolderResearch: 'Research',
      wsWorkspace: 'Workspace',
      wsShared: 'Shared',
      wsSynced: 'Synced',
      wsOnline: '2 online',
      wsSaved: 'Saved',
      wsCaption: 'Interactive preview: toggle a checklist task, follow a wiki link, or switch palettes below',
      noteLaunchTitle: 'Launch Plan',
      notePrinciplesTitle: 'Design Principles',
      noteOcrTitle: 'OCR & Search',
      propStatus: 'Status',
      propTags: 'Tags',
      propTasks: 'Tasks',
      propScope: 'Scope',
      propEngine: 'Engine',
      statusActive: 'active',
      statusEvergreen: 'evergreen',
      statusIndexed: 'indexed',
      scopeValue: 'Web / PWA / Desktop',
      launchSubhead: 'Monos Cloud release',
      launchIntro: 'Ship a calm, self-hosted cloud notes workspace backed by PostgreSQL 16, Redis 7, SeaweedFS S3, and a dedicated BullMQ worker.',
      launchChecklistAria: 'Launch checklist',
      task1: 'Multi-replica API behind Traefik with Redis pub/sub',
      task2: 'Automated off-site Backblaze B2 backups',
      task3: 'Public links and real-time Yjs co-editing',
      task4: 'Share final product notes and invite collaborators',
      relatedLabel: 'Related:',
      backlinksLabel: 'Backlinks:',
      relatedAnd: 'and',
      linkPrinciples: 'Design Principles',
      linkLaunch: 'Launch Plan',
      linkOcr: 'OCR & Search',
      principlesBody1: 'Monos stays quiet so your writing holds the page. Six editorial palettes ship in both light and dark modes with contrast-checked ink and bundled Latin and Cyrillic typography.',
      calloutTitle: 'Quiet by default',
      calloutBody: 'No telemetry banners, no pop-up upsells, and no chrome fighting for attention while you write.',
      ocrBody1: 'Uploaded PDFs and screenshots are queued on BullMQ and extracted asynchronously by the worker using tesseract-ocr and pdftoppm, then indexed alongside titles, tags, and Markdown bodies.',
      attachmentHint: 'Indexed text ready in PostgreSQL',
      featuresTitle: 'Everything you need, nothing loud',
      featuresLede: 'Built as a focused workspace for personal thinking, small-team collaboration, and clean public writing.',
      feat1Title: 'Editor & wiki links',
      feat1Body: 'TipTap editor with clean Markdown and YAML frontmatter underneath, [[wiki links]], backlinks, embeds, templates, and property tables.',
      feat2Title: 'Search & worker OCR',
      feat2Body: 'PostgreSQL pg_trgm substring search across titles, tags, notes, and text extracted from PDFs and screenshots by the BullMQ worker.',
      feat3Title: 'Co-editing & publishing',
      feat3Body: 'Real-time Yjs collaboration over Redis pub/sub, shared folders with roles, comments, and public links for notes or whole sections.',
      feat4Title: 'Privacy & encryption',
      feat4Body: 'Invite-only Argon2id accounts, optional AES-256-GCM note locking held in memory only, zero telemetry, and full Markdown ZIP export.',
      feat5Title: 'Offline PWA & desktop',
      feat5Body: 'Installable mobile and desktop PWA with IndexedDB caching plus a thin Electron shell for macOS, Windows, and Linux.',
      feat6Title: 'MCP, clipper & email',
      feat6Body: 'Stateless /mcp endpoint with hashed bearer tokens for AI tools, Manifest V3 Web Clipper, and inbound email-to-note webhooks.',
      palettesTitle: 'Six editorial palettes',
      palettesLede: 'Click any swatch to re-theme the page and workspace preview live',
      palettesGroupAria: 'Editorial palettes',
      modeLight: 'Light',
      modeDark: 'Dark',
      modeSystem: 'System',
      paletteWashi: 'Washi',
      paletteCanvas: 'Canvas',
      paletteFjord: 'Fjord',
      paletteGrove: 'Grove',
      paletteIndigo: 'Indigo',
      paletteClay: 'Clay',
      deployTitle: 'Run it anywhere you own',
      deployLede: 'Self-host the full scalable stack with Docker Compose, or connect through the thin desktop client.',
      dockerTitle: 'Self-host with Docker Compose',
      dockerDesc: 'Copy .env.example, generate strong secrets, and launch the full stack behind Caddy, Traefik, or Nginx.',
      svcApi: 'Express API, Yjs hub, /mcp, SSE events, built SPA (8001)',
      svcWorker: 'BullMQ OCR (tesseract-ocr, pdftoppm), previews, reminders, GC',
      svcPostgres: 'PostgreSQL 16 with Drizzle ORM and pg_trgm search',
      svcRedis: 'Pub/sub across replicas, lock sessions, rate limits, queues',
      svcSeaweed: 'S3-compatible object storage for bodies, versions, attachments',
      deployGuideBtn: 'Deployment guide',
      desktopTitle: 'Thin desktop client',
      desktopDesc: 'Connects directly to your Monos Cloud server with native menus, system printing, and offline fallback while storing no notes locally.',
      platMac: '.dmg for Apple silicon and Intel (Open Anyway once while unsigned)',
      platWin: 'NSIS .exe installer (SmartScreen asks once)',
      platLinux: '.AppImage and .deb packages, ready to launch',
      macQuarantineSummary: 'macOS Gatekeeper command',
      mcpGuideBtn: 'MCP guide',
      latestReleaseBtn: 'Latest release',
      copyBtn: 'Copy',
      copiedBtn: 'Copied',
      footerCopy: 'Monos Cloud (MIT license) © 2026 aa-blinov',
      footerAria: 'Project links',
      footApp: 'App',
      footGitHub: 'GitHub',
      footDeploy: 'Deploy',
      footReleases: 'Releases',
    },
    ru: {
      pageTitle: 'Monos Cloud — спокойное облако для заметок, которые остаются вашими',
      skip: 'Перейти к содержимому',
      brandAria: 'Monos, наверх',
      navAria: 'Разделы',
      navFeatures: 'Возможности',
      navThemes: 'Темы',
      navDeploy: 'Запуск',
      langAria: 'Язык',
      modeToggleAria: 'Переключить тему оформления',
      modeAria: 'Режим оформления',
      headerCta: 'Открыть Monos',
      eyebrowLicense: 'Открытый код MIT',
      heroTitle: 'Спокойное облачное пространство для ваших заметок',
      heroLede: 'Пишите в Markdown, редактируйте вдвоём в реальном времени, публикуйте целые разделы и ищите внутри PDF на собственном стеке PostgreSQL, Redis и S3.',
      heroPrimary: 'Открыть Monos Cloud',
      heroSecondary: 'Запустить в Docker',
      heroFine: 'Свободная лицензия MIT (PWA в браузере, Docker Compose, тонкий клиент)',
      wsAria: 'Интерактивный предпросмотр рабочей области Monos',
      wsSidebarAria: 'Примеры разделов',
      wsMobileTabsAria: 'Примеры заметок',
      wsOpenLaunchAria: 'Открыть План запуска',
      wsInbox: 'Входящие',
      wsTasks: 'Задачи',
      wsAllNotes: 'Все заметки',
      wsSections: 'Разделы',
      wsFolderProduct: 'Продукт',
      wsFolderResearch: 'Исследования',
      wsWorkspace: 'Пространство',
      wsShared: 'Общие',
      wsSynced: 'Синхронизировано',
      wsOnline: '2 онлайн',
      wsSaved: 'Сохранено',
      wsCaption: 'Интерактивный пример: отметьте задачу, перейдите по вики-ссылке или выберите палитру ниже',
      noteLaunchTitle: 'План запуска',
      notePrinciplesTitle: 'Принципы дизайна',
      noteOcrTitle: 'Поиск и OCR',
      propStatus: 'Статус',
      propTags: 'Теги',
      propTasks: 'Задачи',
      propScope: 'Платформы',
      propEngine: 'Движок',
      statusActive: 'активно',
      statusEvergreen: 'постоянная',
      statusIndexed: 'в индексе',
      scopeValue: 'Веб / PWA / Десктоп',
      launchSubhead: 'Релиз Monos Cloud',
      launchIntro: 'Спокойное облачное приложение для заметок на PostgreSQL 16, Redis 7, SeaweedFS S3 и выделенном воркере BullMQ.',
      launchChecklistAria: 'Список задач запуска',
      task1: 'Несколько реплик API за Traefik с Redis pub/sub',
      task2: 'Автоматические бэкапы в Backblaze B2',
      task3: 'Публичные ссылки и совместная правка через Yjs',
      task4: 'Опубликовать заметки и пригласить соавтора',
      relatedLabel: 'Связано:',
      backlinksLabel: 'Ссылаются:',
      relatedAnd: 'и',
      linkPrinciples: 'Принципы дизайна',
      linkLaunch: 'План запуска',
      linkOcr: 'Поиск и OCR',
      principlesBody1: 'Monos не отвлекает от текста. Шесть редакционных палитр работают в светлом и тёмном режимах с проверенным контрастом и встроенной кириллической и латинской типографикой.',
      calloutTitle: 'Тихий по умолчанию',
      calloutBody: 'Без телеметрии, всплывающих баннеров и лишнего визуального шума во время работы с текстом.',
      ocrBody1: 'Загруженные PDF и скриншоты ставятся в очередь BullMQ, распознаются воркером через tesseract-ocr и pdftoppm и попадают в общий поиск вместе с заголовками, тегами и Markdown.',
      attachmentHint: 'Текст распознан и добавлен в индекс PostgreSQL',
      featuresTitle: 'Всё нужное и ничего лишнего',
      featuresLede: 'Продуманное пространство для личных заметок, совместной работы вдвоём и аккуратных публикаций.',
      feat1Title: 'Редактор и связи',
      feat1Body: 'TipTap поверх чистого Markdown и YAML frontmatter, [[вики-ссылки]], обратные ссылки, встраивания, шаблоны и таблица свойств.',
      feat2Title: 'Поиск и OCR',
      feat2Body: 'Поиск по подстроке в PostgreSQL pg_trgm по заголовкам, тегам, тексту и содержимому PDF и скриншотов от воркера BullMQ.',
      feat3Title: 'Совместная работа',
      feat3Body: 'Правка в реальном времени через Yjs и Redis pub/sub, общие папки с ролями, комментарии и публичные ссылки на заметки и разделы.',
      feat4Title: 'Приватность и шифрование',
      feat4Body: 'Аккаунты по приглашениям с Argon2id, шифрование заметок AES-256-GCM с ключом только в памяти, ноль телеметрии и экспорт в ZIP.',
      feat5Title: 'PWA и тонкий клиент',
      feat5Body: 'Устанавливаемое PWA с офлайн-кэшем IndexedDB и тонкая оболочка Electron для macOS, Windows и Linux без локального хранения базы.',
      feat6Title: 'MCP, клиппер и почта',
      feat6Body: 'Эндпоинт /mcp с хэшированными токенами для AI-клиентов, расширение Web Clipper (Manifest V3) и приём писем по секретному адресу.',
      palettesTitle: 'Шесть редакционных палитр',
      palettesLede: 'Нажмите любую карточку, чтобы сразу перекрасить страницу и предпросмотр',
      palettesGroupAria: 'Редакционные палитры',
      modeLight: 'Светлая',
      modeDark: 'Тёмная',
      modeSystem: 'Система',
      paletteWashi: 'Бумага',
      paletteCanvas: 'Холст',
      paletteFjord: 'Фьорд',
      paletteGrove: 'Лес',
      paletteIndigo: 'Индиго',
      paletteClay: 'Глина',
      deployTitle: 'Работает на вашей инфраструктуре',
      deployLede: 'Разверните масштабируемый стек в Docker Compose или откройте облако через тонкий клиент.',
      dockerTitle: 'Запуск в Docker Compose',
      dockerDesc: 'Скопируйте .env.example, задайте надёжные секреты и поднимите весь стек за Caddy, Traefik или Nginx.',
      svcApi: 'Express API, Yjs-хаб, /mcp, SSE-события, собранный SPA (8001)',
      svcWorker: 'BullMQ OCR (tesseract-ocr, pdftoppm), превью, напоминания, GC',
      svcPostgres: 'PostgreSQL 16 с Drizzle ORM и поиском pg_trgm',
      svcRedis: 'Pub/sub между репликами, сессии блокировок, лимиты, очереди',
      svcSeaweed: 'S3-хранилище для текстов заметок, версий и вложений',
      deployGuideBtn: 'Инструкция по запуску',
      desktopTitle: 'Тонкий десктоп-клиент',
      desktopDesc: 'Подключается напрямую к вашему серверу Monos Cloud: нативное меню, системная печать и экран офлайна без хранения заметок на диске.',
      platMac: '.dmg для Apple silicon и Intel (при первом запуске «Открыть всё равно»)',
      platWin: 'Установщик NSIS .exe (SmartScreen спросит один раз)',
      platLinux: 'Пакеты .AppImage и .deb, готовы к запуску',
      macQuarantineSummary: 'Команда для macOS Gatekeeper',
      mcpGuideBtn: 'Руководство MCP',
      latestReleaseBtn: 'Последний релиз',
      copyBtn: 'Скопировать',
      copiedBtn: 'Скопировано',
      footerCopy: 'Monos Cloud (лицензия MIT) © 2026 aa-blinov',
      footerAria: 'Ссылки проекта',
      footApp: 'Приложение',
      footGitHub: 'GitHub',
      footDeploy: 'Запуск',
      footReleases: 'Релизы',
    },
  };

  var NOTE_META = {
    launch: { folderKey: 'wsFolderProduct', titleKey: 'noteLaunchTitle' },
    principles: { folderKey: 'wsFolderProduct', titleKey: 'notePrinciplesTitle' },
    ocr: { folderKey: 'wsFolderResearch', titleKey: 'noteOcrTitle' },
  };

  var state = {
    lang: document.documentElement.getAttribute('lang') === 'ru' ? 'ru' : 'en',
    theme: document.documentElement.getAttribute('data-theme') || 'washi',
    mode: document.documentElement.getAttribute('data-mode') || 'light',
    note: 'launch',
    tasks: [true, true, true, false],
  };

  if (VALID_THEMES.indexOf(state.theme) === -1) state.theme = 'washi';
  if (VALID_MODES.indexOf(state.mode) === -1) state.mode = 'light';

  function persist(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (e) {}
  }

  function effectiveMode() {
    if (state.mode === 'dark' || state.mode === 'light') return state.mode;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function updateThemeMeta() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    var map = effectiveMode() === 'dark' ? META_DARK : META_LIGHT;
    meta.setAttribute('content', map[state.theme] || map.washi);
  }

  function updateTaskProgress() {
    var total = state.tasks.length;
    var done = 0;
    for (var i = 0; i < total; i += 1) {
      if (state.tasks[i]) done += 1;
    }
    var fill = document.getElementById('ws-progress-fill');
    var label = document.getElementById('ws-progress-label');
    if (fill) fill.style.width = Math.round((done / total) * 100) + '%';
    if (label) {
      label.textContent = state.lang === 'ru'
        ? done + ' из ' + total + ' задач'
        : done + ' of ' + total + ' tasks';
    }
  }

  function applyNote(noteId) {
    if (!NOTE_META[noteId]) return;
    state.note = noteId;
    var dict = COPY[state.lang];
    var panels = document.querySelectorAll('[data-panel]');
    Array.prototype.forEach.call(panels, function (panel) {
      if (panel.getAttribute('data-panel') === noteId) {
        panel.removeAttribute('hidden');
      } else {
        panel.setAttribute('hidden', 'hidden');
      }
    });
    var buttons = document.querySelectorAll('[data-demo-note]');
    Array.prototype.forEach.call(buttons, function (btn) {
      if (btn.getAttribute('data-demo-note') === noteId) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });
    var crumbFolder = document.getElementById('ws-crumb-folder');
    var crumbNote = document.getElementById('ws-crumb-note');
    if (crumbFolder) crumbFolder.textContent = dict[NOTE_META[noteId].folderKey];
    if (crumbNote) crumbNote.textContent = dict[NOTE_META[noteId].titleKey];
  }

  function applyLang(lang) {
    state.lang = lang === 'ru' ? 'ru' : 'en';
    persist('monos-site-lang', state.lang);
    document.documentElement.setAttribute('lang', state.lang);
    var dict = COPY[state.lang];
    document.title = dict.pageTitle;

    var nodes = document.querySelectorAll('[data-i18n]');
    Array.prototype.forEach.call(nodes, function (el) {
      var key = el.getAttribute('data-i18n');
      if (Object.prototype.hasOwnProperty.call(dict, key)) {
        el.textContent = dict[key];
      }
    });

    var ariaNodes = document.querySelectorAll('[data-i18n-aria]');
    Array.prototype.forEach.call(ariaNodes, function (el) {
      var key = el.getAttribute('data-i18n-aria');
      if (Object.prototype.hasOwnProperty.call(dict, key)) {
        el.setAttribute('aria-label', dict[key]);
      }
    });

    var langButtons = document.querySelectorAll('[data-lang-btn]');
    Array.prototype.forEach.call(langButtons, function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-lang-btn') === state.lang ? 'true' : 'false');
    });

    applyNote(state.note);
    updateTaskProgress();
  }

  function applyTheme(theme) {
    if (VALID_THEMES.indexOf(theme) === -1) return;
    state.theme = theme;
    persist('monos-site-theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
    var themeButtons = document.querySelectorAll('[data-theme-btn]');
    Array.prototype.forEach.call(themeButtons, function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-theme-btn') === theme ? 'true' : 'false');
    });
    updateThemeMeta();
  }

  function applyMode(mode) {
    if (VALID_MODES.indexOf(mode) === -1) return;
    state.mode = mode;
    persist('monos-site-mode', mode);
    document.documentElement.setAttribute('data-mode', mode);
    var modeButtons = document.querySelectorAll('[data-mode-btn]');
    Array.prototype.forEach.call(modeButtons, function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-mode-btn') === mode ? 'true' : 'false');
    });
    updateThemeMeta();
  }

  function copyWithSelection(text, done) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'absolute';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    try {
      if (document.execCommand('copy')) done();
    } catch (e) {}
    document.body.removeChild(area);
  }

  function crossfade(change) {
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (document.startViewTransition && !calm) document.startViewTransition(change);
    else change();
  }

  function bindEvents() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-lang-btn]'), function (btn) {
      btn.addEventListener('click', function () {
        applyLang(btn.getAttribute('data-lang-btn'));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-theme-btn]'), function (btn) {
      btn.addEventListener('click', function () {
        crossfade(function () { applyTheme(btn.getAttribute('data-theme-btn')); });
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-mode-btn]'), function (btn) {
      btn.addEventListener('click', function () {
        crossfade(function () { applyMode(btn.getAttribute('data-mode-btn')); });
      });
    });

    var quickToggle = document.getElementById('mode-quick-toggle');
    if (quickToggle) {
      quickToggle.addEventListener('click', function () {
        crossfade(function () { applyMode(effectiveMode() === 'dark' ? 'light' : 'dark'); });
      });
    }

    Array.prototype.forEach.call(document.querySelectorAll('[data-demo-note]'), function (btn) {
      btn.addEventListener('click', function () {
        applyNote(btn.getAttribute('data-demo-note'));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-demo-note-trigger]'), function (btn) {
      btn.addEventListener('click', function () {
        applyNote(btn.getAttribute('data-demo-note-trigger'));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-task-id]'), function (btn) {
      btn.addEventListener('click', function () {
        var idx = parseInt(btn.getAttribute('data-task-id'), 10);
        if (isNaN(idx) || idx < 0 || idx >= state.tasks.length) return;
        state.tasks[idx] = !state.tasks[idx];
        btn.setAttribute('aria-checked', state.tasks[idx] ? 'true' : 'false');
        updateTaskProgress();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-copy]'), function (btn) {
      btn.addEventListener('click', function () {
        var text = btn.getAttribute('data-copy');
        var done = function () {
          var dict = COPY[state.lang];
          btn.textContent = dict.copiedBtn;
          btn.setAttribute('aria-live', 'polite');
          window.setTimeout(function () {
            btn.textContent = COPY[state.lang].copyBtn;
          }, 1400);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () {
            copyWithSelection(text, done);
          });
          return;
        }
        copyWithSelection(text, done);
      });
    });

    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function () {
        if (state.mode === 'system') updateThemeMeta();
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  }

  function init() {
    applyTheme(state.theme);
    applyMode(state.mode);
    applyLang(state.lang);
    bindEvents();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
