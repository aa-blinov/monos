import { test } from '@playwright/test';
import fs from 'node:fs';
import { prepareMonos } from './support/monos.js';

const OUT = '/tmp/ux-review';

const NOTES = [
  {
    title: 'План на неделю',
    category: 'Работа',
    tags: ['план', 'работа'],
    content: [
      '## Что важно',
      '',
      '- Дописать главу: [[Глава 2]]',
      '- Созвон с командой во вторник',
      '- Разобрать входящие',
      '',
      '## Заметки',
      '',
      'Ссылка на [[Идеи для лендинга]] и на [[Список книг]].',
      '',
      '> Сначала сделать то, что двигает дело.',
    ].join('\n'),
  },
  {
    title: 'Глава 2',
    category: 'Работа',
    tags: ['текст'],
    content: [
      '## Утро',
      '',
      'Город просыпался медленно, будто кто-то тянул занавес с той стороны реки. Она налила кофе и открыла тетрадь на середине — там, где вчера остановилась. Свет ложился на стол широкой полосой, и в этой полосе было видно каждую пылинку.',
      '',
      '## Что хочу сказать',
      '',
      'Героиня не выбирает между двумя дорогами, она выбирает между двумя версиями себя. Это не конфликт обстоятельств, а конфликт привычки.',
      '',
      'Смотри также [[План на неделю]].',
    ].join('\n'),
  },
  {
    title: 'Идеи для лендинга',
    category: 'Работа',
    tags: ['идеи'],
    content: [
      '## Черновик',
      '',
      '1. Заголовок про то, что заметки остаются файлами',
      '2. Один экран — одна мысль',
      '3. Кнопка «Попробовать» без регистрации',
    ].join('\n'),
  },
  {
    title: 'Список книг',
    category: 'Дом',
    tags: ['книги'],
    content: ['- Урсула Ле Гуин, «Земноморье»', '- Тони Моррисон, «Песнь Соломона»', '- Тед Чан, «История твоей жизни»'].join('\n'),
  },
  {
    title: 'Дневник',
    category: 'Дом',
    tags: ['дневник'],
    content: ['Сегодня получилось начать раньше обычного и не открывать почту до десяти.', '', 'Завтра: та же попытка.'].join('\n'),
  },
];

test('ux screenshots', async ({ page }) => {
  test.setTimeout(240_000);
  fs.mkdirSync(OUT, { recursive: true });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await prepareMonos(page);

  // The real first-run state: the language of the person, and the default face, not the mono one a test forces.
  await page.request.post('/api/settings', {
    data: {
      locale: 'ru',
      theme: 'gruvbox',
      fontFamily: 'Medeo Sans',
      fontSize: 'medium',
      editorFontSize: 'md',
      noteMode: 'rich',
    },
  });
  await page.addInitScript(() => {
    localStorage.setItem('locale', 'ru');
    localStorage.setItem('darkMode', 'true');
  });

  for (const note of NOTES) {
    await page.request.post('/api/notes/create', { data: note });
  }
  await page.request.post('/api/notes/create', { data: { title: 'Рецепт', category: 'Дом', tags: ['книги'], content: 'Тепло и просто.' } });

  const shot = async (name) => {
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  };

  await page.goto('/');
  await page.waitForTimeout(1400);
  await shot('d-board');

  await page.goto('/notes/Работа/Глава 2.md');
  await page.waitForTimeout(1400);
  await shot('d-note');

  await page.getByRole('button', { name: /Структура|Outline/i }).first().click().catch(() => {});
  await page.waitForTimeout(900);
  await shot('d-note-outline');

  await page.goto('/settings');
  await page.waitForTimeout(1400);
  await shot('d-settings');

  await page.goto('/settings');
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: /Внешний вид|Appearance/i }).first().click().catch(() => {});
  await page.waitForTimeout(900);
  await shot('d-settings-appearance');

  await page.goto('/help');
  await page.waitForTimeout(1600);
  await shot('d-help');

  await page.goto('/');
  await page.waitForTimeout(900);
  await page.keyboard.press('Meta+k');
  await page.waitForTimeout(600);
  await page.keyboard.type('глав');
  await page.waitForTimeout(900);
  await shot('d-palette');

  await page.goto('/');
  await page.waitForTimeout(900);
  await page.getByRole('searchbox').first().fill('кофе');
  await page.waitForTimeout(1600);
  await shot('d-search');

  const extras = [
    ['/favorites', 'd-favorites'],
    ['/templates', 'd-templates'],
    ['/trash', 'd-trash'],
    ['/map', 'd-map'],
    ['/attachments', 'd-attachments'],
  ];
  for (const [url, name] of extras) {
    await page.goto(url);
    await page.waitForTimeout(1700);
    await shot(name);
  }

  // Phone
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.waitForTimeout(1400);
  await shot('p-board');

  await page.goto('/notes/Работа/Глава 2.md');
  await page.waitForTimeout(1400);
  await shot('p-note');

  await page.getByRole('button', { name: /Открыть боковую панель|Open sidebar/i }).first().click();
  await page.waitForTimeout(800);
  await shot('p-sidebar');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);

  await page.goto('/settings');
  await page.waitForTimeout(1400);
  await shot('p-settings');

  await page.goto('/help');
  await page.waitForTimeout(1400);
  await shot('p-help');
});
