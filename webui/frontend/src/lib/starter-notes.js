/**
 * Localized starter notes created when a user clicks "Add examples" on the
 * empty Cloud board. Each note showcases frontmatter, tags, tasks, callouts,
 * and cross-links without overwriting anything already in the vault.
 */

export function buildStarterNotes(lang = 'en') {
  if (lang === 'ru') {
    return [
      {
        title: 'Добро пожаловать в Monos',
        category: 'Начало работы',
        tags: ['старт', 'обзор'],
        content: `---
title: "Добро пожаловать в Monos"
tags: [старт, обзор]
category: "Начало работы"
status: "active"
---

Это ваше личное облачное хранилище заметок. Всё сохраняется автоматически по мере ввода текста.

## С чего начать

- [x] Войти в своё пространство Monos Cloud
- [ ] Открыть [[Руководство по редактору]] и попробовать команды \`/\`
- [ ] Записать задачи на ближайшие дни в [[План недели]]
- [ ] Пригласить коллегу или поделиться ссылкой на нужный раздел

> [!tip] Быстрая навигация
> Нажмите \`Cmd/Ctrl + K\`, чтобы мгновенно найти заметку, тег или команду.
`,
      },
      {
        title: 'Руководство по редактору',
        category: 'Начало работы',
        tags: ['редактор', 'подсказки'],
        content: `---
title: "Руководство по редактору"
tags: [редактор, подсказки]
category: "Начало работы"
status: "evergreen"
---

Редактор хранит чистый Markdown с YAML-свойствами сверху, чтобы заметки всегда оставались переносимыми.

## Полезные приёмы

- Наберите \`/\` в новой строке, чтобы вставить заголовок, список задач, таблицу или блок кода
- Наберите \`[[\`, чтобы связать эту заметку с любой другой, например с [[Добро пожаловать в Monos]]
- Добавьте \`#тег\` или поле в таблице свойств, чтобы потом быстро фильтровать доску
- Загрузите PDF или скриншот — воркер распознает текст через OCR и добавит его в поиск

> [!note] Совместная работа и публикации
> Любой заметкой или целой папкой можно поделиться с соавтором в реальном времени или открыть по чистой публичной ссылке.
`,
      },
      {
        title: 'План недели',
        category: 'Начало работы',
        tags: ['задачи', 'план'],
        content: `---
title: "План недели"
tags: [задачи, план]
category: "Начало работы"
status: "active"
---

Лёгкий шаблон для регулярного планирования. См. также [[Добро пожаловать в Monos]].

## Фокус недели

- [ ] Записать три главные цели
- [ ] Перенести нужные заметки из Obsidian, Notion или Joplin через импорт ZIP
- [ ] Настроить любимую палитру в Настройках
`,
      },
    ];
  }

  return [
    {
      title: 'Welcome to Monos',
      category: 'Getting Started',
      tags: ['start', 'overview'],
      content: `---
title: "Welcome to Monos"
tags: [start, overview]
category: "Getting Started"
status: "active"
---

This is your private cloud vault for notes. Everything saves automatically as you type.

## Quick first steps

- [x] Sign in to your Monos Cloud workspace
- [ ] Open [[Editor Guide]] and try typing \`/\`
- [ ] Jot down a few priorities in [[Weekly Plan]]
- [ ] Share a note or publish a whole section with a clean link

> [!tip] Fast navigation
> Press \`Cmd/Ctrl + K\` anytime to jump straight to any note, tag, or command.
`,
    },
    {
      title: 'Editor Guide',
      category: 'Getting Started',
      tags: ['editor', 'tips'],
      content: `---
title: "Editor Guide"
tags: [editor, tips]
category: "Getting Started"
status: "evergreen"
---

The editor keeps clean Markdown with YAML frontmatter underneath, so your notes stay portable.

## Handy shortcuts

- Type \`/\` on a new line to insert headings, checklists, tables, or code blocks
- Type \`[[\` to link directly to another note, such as [[Welcome to Monos]]
- Add \`#tags\` or structured properties to filter your board later
- Drop in a PDF or screenshot and the worker will extract text with OCR for search

> [!note] Co-editing and publishing
> Share any note or entire folder for real-time editing, or publish a clean public link when you are ready.
`,
    },
    {
      title: 'Weekly Plan',
      category: 'Getting Started',
      tags: ['tasks', 'plan'],
      content: `---
title: "Weekly Plan"
tags: [tasks, plan]
category: "Getting Started"
status: "active"
---

A lightweight sheet for weekly focus. Related: [[Welcome to Monos]].

## Priorities

- [ ] Write down three key goals for the week
- [ ] Bring existing notes from Obsidian, Notion, or Joplin via ZIP import
- [ ] Pick your favorite editorial palette in Settings
`,
    },
  ];
}
