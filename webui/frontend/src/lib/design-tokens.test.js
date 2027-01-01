import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The design system, as an executable contract.
 *
 * Every scale below was measured from the code first and documented to match,
 * not the other way round. What this file protects is not the current values —
 * it is the *set*: a value that is not on its scale is drift, and drift is how
 * a codebase that is technically consistent ends up visually arbitrary.
 *
 * Two spellings of the same number are allowed for icons (`size="16"` and
 * `w-4 h-4`) because both are unambiguous; what is forbidden is a number that
 * is not on the scale.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '..');
const files = [
  ...fs.readdirSync(path.join(SRC, 'components'))
    .filter((f) => f.endsWith('.svelte'))
    .map((f) => path.join(SRC, 'components', f)),
  path.join(SRC, 'App.svelte'),
  path.join(SRC, 'app.css'),
];

const read = (file) => fs.readFileSync(file, 'utf-8');

/** Control and icon heights live on the 4px grid, no holes. */
const CONTROL_SCALE = [0, 24, 28, 32, 36, 40, 44];
/** Icon optical sizes: inline, dense row, default toolbar, page level. */
const ICON_SCALE = [12, 14, 16, 20, 24];
/** Spacing steps that live on the 4px grid. */
const SPACING_SCALE = [0, 2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36, 40, 48, 64];
/**
 * Corners by role. `xl` is the single container radius — cards, modals and
 * panels are the same kind of surface, so they are the same rounded square;
 * density changes their size, never their shape. `2xl` and `3xl` used to let
 * cards round differently per density while modals stayed square, which is
 * exactly the drift this list now prevents.
 */
// `none` — явный ноль. Нужен не для красоты, а чтобы снять радиус, который
// достался по наследству: например `code` внутри `pre` получает форму
// инлайн-чипа от селектора для `code`, и без явного обнуления блок кода
// остаётся со скруглённым внутренним углом.
const RADIUS_SCALE = ['none', 'ui', 'full'];
/** The radius a card, a modal and a panel must share. */
const CONTAINER_RADIUS = 'ui';
/** The same scale in px, for radii written directly in CSS. */
const CSS_RADIUS_PX = [0];
/** What each documented token must claim, in px. */
const CSS_RADIUS_PX_BY_TOKEN = { ui: 6 };

const TW_SPACING = {
  0: 0, 0.5: 2, 1: 4, 1.5: 6, 2: 8, 2.5: 10, 3: 12, 3.5: 14, 4: 16,
  5: 20, 6: 24, 7: 28, 8: 32, 9: 36, 10: 40, 11: 44, 12: 48, 14: 56, 16: 64,
};

test('heights on buttons, inputs and icon buttons stay on the control scale', () => {
  const offenders = [];
  // h-N is a control height unless it is paired with w-N on an icon.
  const controlTag = /<(button|input|select|textarea)\b[^>]*\bclass="([^"]*)"/g;
  for (const file of files) {
    const source = read(file);
    for (const [, tag, className] of source.matchAll(controlTag)) {
      for (const m of className.matchAll(/\bh-(\d+(?:\.\d+)?)\b/g)) {
        const px = TW_SPACING[Number(m[1])];
        if (px === undefined || CONTROL_SCALE.includes(px)) continue;
        offenders.push(`${path.basename(file)} <${tag}> h-${m[1]} (${px}px)`);
      }
    }
  }
  assert.deepEqual(offenders, [], `высота контрола вне шкалы ${CONTROL_SCALE.join('/')}: ${offenders.join(', ')}`);
});

test('icons use only the icon scale', () => {
  const offenders = [];
  const iconAttrs = /\b(?:size|w|h)-(\d+(?:\.\d+)?)\b/g;
  const ICON_COMPONENT = /<(?:Icon\.)?[A-Z][A-Za-z]*\s[^>]*class="([^"]*)"[^>]*\/?>/g;

  for (const file of files) {
    const source = read(file);
    // lucide size="N"
    for (const m of source.matchAll(/<[A-Z][A-Za-z]*\b[^>]*\bsize="(\d+)"/g)) {
      if (!ICON_SCALE.includes(Number(m[1]))) offenders.push(`${path.basename(file)} size="${m[1]}"`);
    }
    // class-based w-N h-N / h-N w-N icon sizing
    for (const [, cls] of source.matchAll(ICON_COMPONENT)) {
      const w = cls.match(/\bw-(\d+(?:\.\d+)?)\b/);
      const h = cls.match(/\bh-(\d+(?:\.\d+)?)\b/);
      if (!w || !h || w[1] !== h[1]) continue; // only paired w/h is an icon box
      const px = Number(w[1]) * 4;
      // A paired box at control scale is a tappable icon button, not a glyph.
      if (px >= 28) continue;
      if (!ICON_SCALE.includes(px)) offenders.push(`${path.basename(file)} w-${w[1]} h-${h[1]} (${px}px)`);
    }
  }
  assert.deepEqual(offenders, [], `размер иконки вне шкалы ${ICON_SCALE.join('/')}: ${offenders.join(', ')}`);
});

test('spacing utilities stay on the 4px grid', () => {
  const offenders = [];
  const SPACING_PROP = /(?<![\w-])(p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-y|space-x)-(\d+(?:\.\d+)?)(?![\w.-])/g;
  for (const file of files) {
    for (const m of read(file).matchAll(SPACING_PROP)) {
      const px = TW_SPACING[Number(m[2])];
      if (px === undefined || SPACING_SCALE.includes(px)) continue;
      offenders.push(`${path.basename(file)} ${m[1]}-${m[2]} (${px}px)`);
    }
  }
  assert.deepEqual(offenders, [], `отступ вне сетки: ${offenders.join(', ')}`);
});

test('no arbitrary spacing values — a literal px means the scale was bypassed', () => {
  const offenders = [];
  const ARBITRARY = /\b(?:p|px|py|pt|pb|m|mx|my|mt|mb|ml|mr|gap|space-y|space-x)-\[(?!\s*(?:length:)?var\()[^\]]+\]/g;
  for (const file of files) {
    for (const m of read(file).matchAll(ARBITRARY)) {
      // rem and vh are positions, not spacing steps
      if (/rem|vh|vw|dvh/.test(m[0])) continue;
      offenders.push(`${path.basename(file)} ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, [], `произвольные отступы: ${offenders.join(', ')}`);
});

test('corner radii stay on the radius scale', () => {
  const offenders = [];
  for (const file of files) {
    for (const m of read(file).matchAll(/\brounded-([a-z0-9]+)\b/g)) {
      if (!RADIUS_SCALE.includes(m[1])) offenders.push(`${path.basename(file)} rounded-${m[1]}`);
    }
    // Голое `rounded` — это 4px, шаг мимо шкалы. Проверка выше его не видит:
    // у неё есть дефис в регулярке, и именно поэтому такие углы доживали
    // незамеченными, пока их не посчитали глазами.
    // Разделителем может быть и `:` — так пишутся классы внутри
    // произвольных вариантов Tailwind (`[&_.x]:rounded`), и такой случай
    // проскакивал мимо проверки.
    for (const m of read(file).matchAll(/(^|[\s"'`:])rounded([\s"'`:]|$)/g)) {
      offenders.push(`${path.basename(file)} rounded (4px, вне шкалы)`);
    }
  }
  assert.deepEqual(offenders, [], `радиус вне шкалы: ${offenders.join(', ')}`);
});

test('круглая форма — только там, где она значима', () => {
  // Пилюля — это форма со смыслом: тег, чип, точка цвета, спиннер, сегмент.
  // Квадратная кнопка, нарисованная кругом, — это квадратная кнопка, нарисованная
  // неправильно: глаз сверяет кривизну углов прежде, чем прочтёт хоть слово.
  const offenders = [];
  for (const file of files) {
    for (const m of read(file).matchAll(/class="([^"]*)"/g)) {
      const classes = m[1];
      if (!/\brounded-full\b/.test(classes)) continue;
      // Настоящий квадрат: `w-7` и `h-7` отдельными токенами. `min-w-8` — это
      // не ширина, а минимум, и такие сегменты остаются пилюлями по смыслу.
      const width = /(?:^|\s)w-(\d+)(?=\s|$)/.exec(classes);
      const height = /(?:^|\s)h-(\d+)(?=\s|$)/.exec(classes);
      const size = width && height && width[1] === height[1] ? parseInt(width[1], 10) : 0;
      // Ореолы и прочая декорация не элементы интерфейса: их форму не видит
      // пользователь как кнопку, и требовать от них квадрат незачем.
      const decoration = /(?:^|\s)blur-/.test(classes) || /pointer-events-none/.test(classes);
      // Круг — только у круглого: равные ширина и высота. Тег, поле поиска и
      // переключатель — прямоугольники и берут единый радиус.
      if (!size && !decoration) offenders.push(`${path.basename(file)} ${classes.slice(0, 70)}`);
    }
  }
  assert.deepEqual(offenders, [], `круг у некруглого элемента: ${offenders.join(' | ')}`);
});

test('радиусы, заданные в CSS, тоже лежат на шкале', () => {
  // Классы Tailwind проверяются выше, но радиус можно задать и вручную —
  // и тогда проверка по шкале молча его пропускает.
  const offenders = [];
  for (const file of files) {
    // Единственный допустимый радиус в CSS — var(--radius); число допускается только 0.
    for (const m of read(file).matchAll(/border-radius:\s*([\d.]+)(px|rem)/g)) {
      const value = parseFloat(m[1]) * (m[2] === 'rem' ? 16 : 1);
      if (CSS_RADIUS_PX.includes(Math.round(value * 100) / 100)) continue;
      offenders.push(`${path.basename(file)} border-radius: ${m[1]}${m[2]} (${value}px)`);
    }
  }
  assert.deepEqual(offenders, [], `радиус в CSS вне шкалы: ${offenders.join(', ')}`);
});

test('a floating surface has the one radius', () => {
  // A menu, palette or notice floats over the page with a heavy shadow. A square one reads as a
  // different system next to the rounded modals. Only a drawer pinned to a screen edge stays square.
  const offenders = [];
  for (const file of files) {
    if (!file.endsWith('.svelte')) continue;
    for (const m of read(file).matchAll(/class="([^"]*\bshadow-(?:xl|2xl)\b[^"]*)"/g)) {
      const classes = m[1];
      if (/\brounded-/.test(classes) || /\binset-y-0\b/.test(classes) || /\bhover:shadow/.test(classes)) continue;
      offenders.push(`${path.basename(file)}: ${classes.slice(0, 60)}`);
    }
  }
  assert.deepEqual(offenders, [], `плавающая поверхность без радиуса: ${offenders.join(' | ')}`);
});

test('a bordered rectangle has the one radius', () => {
  // A full border draws the corner for everyone to see, so a bordered box without rounded-ui is a
  // square among rounded ones. Elements with only one side bordered (dividers, underlines) are not boxes.
  const offenders = [];
  for (const file of files) {
    if (!file.endsWith('.svelte')) continue;
    for (const m of read(file).matchAll(/class="([^"]*)"/g)) {
      const tokens = m[1].split(/\s+/);
      if (!tokens.some((t) => /^(?:[a-z]+:)?border$/.test(t))) continue;
      if (/\brounded-/.test(m[1])) continue;
      offenders.push(`${path.basename(file)}: ${m[1].trim().slice(0, 60)}`);
    }
  }
  assert.deepEqual(offenders, [], `рамка без радиуса: ${offenders.join(' | ')}`);
});

test('a text button has no frame and no fill', () => {
  // DESIGN.md: the button is uppercase text. A frame or a fill around it makes a second kind of button.
  const offenders = [];
  for (const file of files) {
    if (!file.endsWith('.svelte')) continue;
    for (const m of read(file).matchAll(/<button\b(?:[^>"{]|"[^"]*"|\{[^}]*\})*?class="([^"]*)"/g)) {
      const tokens = m[1].split(/\s+/);
      if (!tokens.includes('uppercase')) continue;
      // A toggle among options (aria-pressed) shows its chosen state with a frame; that is a choice, not an action.
      if (/aria-pressed=/.test(m[0])) continue;
      const framed = tokens.some((t) => /^(?:[a-z]+:)?border$/.test(t));
      const filled = tokens.some((t) => /^bg-\[var\(--(?:bg-secondary|text-primary)\)\]$/.test(t));
      if (framed || filled) offenders.push(`${path.basename(file)}: ${m[1].trim().slice(0, 60)}`);
    }
  }
  assert.deepEqual(offenders, [], `кнопка в рамке или с заливкой: ${offenders.join(' | ')}`);
});

test('icon stroke width is one value everywhere', () => {
  const offenders = [];
  for (const file of files) {
    for (const m of read(file).matchAll(/strokeWidth="([\d.]+)"/g)) {
      if (m[1] !== '1.7') offenders.push(`${path.basename(file)} strokeWidth="${m[1]}"`);
    }
    // An icon without strokeWidth draws Lucide's default 2, heavier than the rest of the interface.
    for (const m of read(file).matchAll(/<([A-Z][A-Za-z0-9]+) size="\d+"[^>]*\/>/g)) {
      if (!m[0].includes('strokeWidth')) offenders.push(`${path.basename(file)} <${m[1]}> без strokeWidth`);
    }
  }
  assert.deepEqual(offenders, [], `толщина штриха вне шкалы: ${offenders.join(', ')}`);
});

test('the documented scales in DESIGN.md match the ones enforced here', () => {
  const design = read(path.resolve(SRC, '..', '..', '..', 'DESIGN.md'));
  for (const px of CONTROL_SCALE) {
    assert.ok(design.includes(`${px}px`), `DESIGN.md должен документировать контрол ${px}px`);
  }
  for (const px of [12, 14, 16, 20, 24]) {
    assert.ok(design.includes(`${px}px`), `DESIGN.md должен документировать иконку ${px}px`);
  }
  // Отступы и межбуквенное расстояние проверяются ниже по шкале, поэтому шкала должна быть в документе.
  for (const px of [48, 64]) {
    assert.ok(design.includes(`${px}px`), `DESIGN.md должен документировать отступ ${px}px`);
  }
  for (const em of ['0.12em', '0.2em']) {
    assert.ok(design.includes(em), `DESIGN.md должен документировать межбуквенное расстояние ${em}`);
  }
  // Радиусы тоже. Проверки не было — и шкала разъехалась настолько, что
  // карточки скруглялись на 16/24px, а окна не скруглялись вовсе.
  // Смотрим только раздел про углы: `2xl` в таблице высот — другое измерение.
  const radiusSection = design.split('### Corner Radius')[1]?.split('\n### ')[0] || '';
  for (const token of RADIUS_SCALE) {
    assert.ok(radiusSection.includes(`\`${token}\``), `DESIGN.md должен документировать радиус ${token}`);
  }
  for (const token of ['2xl', '3xl']) {
    assert.ok(
      !radiusSection.includes(`| \`${token}\` |`),
      `DESIGN.md больше не документирует радиус ${token}: он выведен из обращения`,
    );
  }
  // Имя токена мало: таблица обязана называть верный размер в пикселях,
  // иначе `sm` можно объявить хоть двадцатью — тест бы не заметил.
  for (const [token, px] of Object.entries(CSS_RADIUS_PX_BY_TOKEN)) {
    const row = new RegExp(`\\| \`${token}\` \\| (\\d+)px \\|`).exec(radiusSection);
    assert.ok(row, `в таблице углов нет строки с размером для ${token}`);
    assert.equal(
      Number(row[1]), px,
      `DESIGN.md обещает ${token} = ${row[1]}px, а по шкале это ${px}px`,
    );
  }
});

test('размер текста — только из шкалы: два токена подписей и ступени Tailwind', () => {
  // 11px — подписи (--text-whisper), 12px — их вторичные подписи (--text-whisper-lg),
  // дальше стандартные ступени Tailwind. Произвольный px или rem в тексте — дрейф.
  const SIZE_TOKENS = ['--text-whisper', '--text-whisper-lg', '--editor-font-size'];
  const offenders = [];
  for (const file of files) {
    for (const m of read(file).matchAll(/text-\[([^\]]+)\]/g)) {
      const value = m[1];
      if (value.startsWith('length:')) {
        const token = /^length:var\((--[a-z-]+)/.exec(value)?.[1];
        if (!SIZE_TOKENS.includes(token)) offenders.push(`${path.basename(file)} text-[${value}]`);
        continue;
      }
      // Цвета (var, color-mix, hex) — не размер.
      if (/var\(|color-mix|#|rgb|hsl/.test(value)) continue;
      offenders.push(`${path.basename(file)} text-[${value}]`);
    }
  }
  assert.deepEqual(offenders, [], `размер текста вне шкалы: ${offenders.join(', ')}`);
});

test('межбуквенное расстояние — два значения: подпись и надзаголовок', () => {
  // 0.12em — подпись (метаданные, поле, чип, слово действия), 0.20em — надзаголовок группы,
  // tracking-tight (-0.025em) — заголовок страницы, tracking-normal — сброс внутри подписи.
  // Кнопка кита несёт 0.10em сама, поэтому в наших файлах его не повторяем.
  // Восемь значений на одну роль (0.08, 0.14, 0.15, 0.16, 0.18, 0.22, 0.24, widest) читались как восемь ролей.
  const ALLOWED = ['tracking-[0.12em]', 'tracking-[0.2em]', 'tracking-tight', 'tracking-normal'];
  const offenders = [];
  for (const file of files) {
    for (const m of read(file).matchAll(/\btracking-(?:\[[0-9.]+em\]|widest|wider|wide|tighter|tight|normal)(?![\w-])/g)) {
      if (ALLOWED.includes(m[0])) continue;
      offenders.push(`${path.basename(file)} ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, [], `межбуквенное расстояние вне шкалы: ${offenders.join(', ')}`);
});

test('отступы — только роли из DESIGN.md, плюс поле страницы по горизонтали', () => {
  // 20, 28, 40, 80 и 96 набирались по одному месту: у них не было роли, и один и тот же блок
  // то дышал двадцатью пикселями, то двадцатью четырьмя. 48 — поле страницы: вертикальным
  // отступом оно не бывает и живёт только как px-12 на колонке.
  const ROLES = [0, 2, 4, 6, 8, 10, 12, 16, 24, 32, 64];
  const PAGE_GUTTER = 48;
  const HORIZONTAL = ['px', 'pl', 'pr', 'ps', 'pe'];
  const map = { ...TW_SPACING, 5: 20, 7: 28, 9: 36, 10: 40, 12: 48, 14: 56, 16: 64, 20: 80, 24: 96 };
  const offenders = [];
  const PROP = /(?<![\w-])(p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-y|space-x)-(\d+(?:\.\d+)?)(?![\w.-])/g;
  for (const file of files) {
    // Note text is a document, not a surface: its heading margins follow a reading ramp (DESIGN.md → Reading rhythm).
    if (path.basename(file) === 'app.css') continue;
    for (const m of read(file).matchAll(PROP)) {
      const px = map[Number(m[2])];
      if (px === undefined) {
        offenders.push(`${path.basename(file)} ${m[0]} (нет такой ступени)`);
        continue;
      }
      if (ROLES.includes(px)) continue;
      if (px === PAGE_GUTTER && HORIZONTAL.includes(m[1])) continue;
      offenders.push(`${path.basename(file)} ${m[0]} (${px}px)`);
    }
  }
  assert.deepEqual(offenders, [], `отступ вне ролей: ${offenders.join(', ')}`);
});

test('заголовок страницы одного размера — display', () => {
  // Карта держала 24 там, где десять других страниц держали 30: заголовок окна на месте заголовка страницы.
  // Глаз этого не называет, но на переходе между страницами видно.
  const offenders = [];
  for (const file of files) {
    for (const m of read(file).matchAll(/<h1\b[^>]*class="([^"]*)"/g)) {
      const cls = m[1];
      if (/\bsr-only\b/.test(cls)) continue; // a heading for a screen reader only
      if (/\btext-3xl\b/.test(cls)) continue;
      offenders.push(`${path.basename(file)}: <h1 class="${cls}">`);
    }
  }
  assert.deepEqual(offenders, [], `заголовок страницы не на ступени display (30px): ${offenders.join(', ')}`);
});

test('окна и карточки делят один радиус', () => {
  // Модалка и карточка — одна и та же поверхность. Если у них разные углы,
  // окно выглядит вклеенным поверх доски.
  const modal = read(path.join(SRC, '..', 'node_modules', '@monos', 'ui', 'src', 'components', 'Modal.svelte'));
  assert.match(
    modal,
    new RegExp(`rounded-${CONTAINER_RADIUS}\\b`),
    'панель модалки должна использовать радиус контейнера',
  );

  for (const name of ['NoteCard.svelte', 'NoteBoard.svelte', 'TrashView.svelte']) {
    const source = read(path.join(SRC, 'components', name));
    assert.match(
      source,
      new RegExp(`rounded-${CONTAINER_RADIUS}\\b`),
      `${name}: карточки должны использовать радиус контейнера`,
    );
    assert.ok(
      !/rounded-(2xl|3xl)\b/.test(source),
      `${name}: крупные радиусы вышли из обращения`,
    );
  }
});
// Tailwind 3 cannot put an opacity on a colour it only knows as var(--x): `hover:bg-[var(--bg-secondary)]/60`
// produces no CSS at all, so the hover silently did nothing. Mix the colour instead:
// `hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)]`.
test('no opacity modifier on a var() colour — Tailwind drops the class', () => {
  const offenders = [];
  for (const file of files) {
    for (const match of read(file).matchAll(/\[var\(--[\w-]+\)\]\/\d+/g)) offenders.push(`${path.relative(SRC, file)}: ${match[0]}`);
  }
  assert.deepEqual(offenders, []);
});

// Tailwind's preflight colours `input::placeholder` gray-400, a blue-grey from no theme here; a bare
// `::placeholder` loses to it on specificity, so every hint in every field came out the wrong colour.
test('placeholders take the theme colour, not the preflight grey', () => {
  const css = read(path.join(SRC, 'app.css'));
  assert.match(css, /input::placeholder,\s*textarea::placeholder[^{]*\{\s*color:\s*var\(--text-secondary\)/);
});

// Items in the interface are set apart by space, a comma or a colon, never by a middle dot ("main · synced",
// "Agent changes · 2", "milk · bread"): the dots read as decoration and crowd small text.
test('no middle-dot separators in the interface text', () => {
  const dirs = [path.join(SRC, 'components'), path.join(SRC, 'lib')];
  const offenders = [];
  for (const dir of dirs) {
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(svelte|js)$/.test(name) || /\.test\.js$/.test(name)) continue;
      const text = read(path.join(dir, name));
      text.split('\n').forEach((line, index) => { if (line.includes('·')) offenders.push(`${path.relative(SRC, path.join(dir, name))}:${index + 1}`); });
    }
  }
  assert.deepEqual(offenders, []);
});

// An interface label does not end with a full stop ("Unpinned.", "The map could not be loaded."): a sentence
// in a label, where nothing follows it, reads as if the text was cut off. An ellipsis is a different mark and
// stays. The help articles are prose and keep their sentences.
test('no trailing full stop in the interface text', async () => {
  const { translations } = await import('./strings.js');
  const literal = /(['"`])((?:(?!\1)[^\\]|\\.)*?)\1/g;
  const found = [];
  const check = (text, key) => {
    for (const match of text.matchAll(literal)) {
      const content = match[2];
      if (content.endsWith('...')) continue;
      if (content.endsWith('.')) found.push(`${key}: …${content.slice(-40)}`);
    }
  };
  const walk = (value, key) => {
    if (typeof value === 'string') check(value, key);
    else if (typeof value === 'function') check(String(value), key);
    else if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${key}[${index}]`));
    else if (value && typeof value === 'object') for (const [name, item] of Object.entries(value)) walk(item, `${key}.${name}`);
  };
  walk(translations.en, 'en');
  walk(translations.ru, 'ru');
  assert.deepEqual(found, []);
});

// The same rule for the Russian text: no long or short dash as a separator (a colon, a comma or a full stop
// does that job), checked on every string and help topic of the Russian interface.
test('no dashes in the Russian interface text', async () => {
  const { translations } = await import('./strings.js');
  const { helpSections } = await import('./help-content.js');
  const found = [];
  const walk = (value, key) => {
    if (typeof value === 'string') { if (/[\u2014\u2013]/.test(value)) found.push(key); }
    else if (typeof value === 'function') { if (/[\u2014\u2013]/.test(String(value))) found.push(key); }
    else if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${key}[${index}]`));
    else if (value && typeof value === 'object') for (const [name, item] of Object.entries(value)) walk(item, `${key}.${name}`);
  };
  walk(translations.ru, 'ru');
  walk(helpSections('ru'), 'help');
  assert.deepEqual(found, []);
});

// Component templates too: a dash between a label and its text, or standing alone for "empty", is a separator
// the interface does without (a colon, a full stop, brackets or a word do the job). Comments are not interface.
test('no dash separators in component markup', () => {
  const found = [];
  for (const file of files) {
    if (!file.endsWith('.svelte')) continue;
    const stripped = read(file)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    stripped.split('\n').forEach((line, index) => { if (/[\u2014\u2013]/.test(line)) found.push(`${path.relative(SRC, file)}:${index + 1}`); });
  }
  assert.deepEqual(found, []);
});

test('no raw Tailwind palette colors in components or app.css', () => {
  const RAW_PALETTE = /\b(?:bg|text|border|ring|fill|stroke|from|to|via|divide|outline|decoration)-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?(?:\/\d+)?(?![\w-])/g;
  const offenders = [];
  for (const file of files) {
    const stripped = read(file)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    stripped.split('\n').forEach((line, index) => {
      for (const m of line.matchAll(RAW_PALETTE)) {
        offenders.push(`${path.relative(SRC, file)}:${index + 1} ${m[0]}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `сырые цвета Tailwind вместо токенов темы: ${offenders.join(', ')}`);
});

test('every referenced CSS custom property is defined', () => {
  const defined = new Set();
  const walkAll = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkAll(full));
      else if (/\.(css|svelte|js)$/.test(entry.name) && !entry.name.endsWith('.test.js')) out.push(full);
    }
    return out;
  };
  const kitStylesDir = path.join(SRC, '..', 'node_modules', '@monos', 'ui', 'src', 'styles');
  const kitCss = fs.existsSync(kitStylesDir)
    ? fs.readdirSync(kitStylesDir).filter((f) => f.endsWith('.css')).map((f) => path.join(kitStylesDir, f))
    : [];
  for (const file of [...walkAll(SRC), ...kitCss]) {
    const source = read(file);
    for (const m of source.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) defined.add(m[1]);
    for (const m of source.matchAll(/setProperty(?:\?\.)?\(\s*['"](--[a-zA-Z0-9-]+)['"]/g)) {
      defined.add(m[1]);
    }
    for (const m of source.matchAll(/style:(--[a-zA-Z0-9-]+)=/g)) defined.add(m[1]);
    for (const m of source.matchAll(/['"](--[a-zA-Z0-9-]+)['"]\s*:/g)) defined.add(m[1]);
  }
  const missing = [];
  for (const file of files) {
    const stripped = read(file)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    stripped.split('\n').forEach((line, index) => {
      for (const m of line.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
        if (!defined.has(m[1])) missing.push(`${path.relative(SRC, file)}:${index + 1} ${m[1]}`);
      }
    });
  }
  assert.deepEqual(missing, [], `ссылки на необъявленные CSS-переменные: ${missing.join(', ')}`);
});

test('no hardcoded hex or rgb colors in component markup, styles, or non-root app.css', () => {
  const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\brgba?\([^)]+\)/g;
  const offenders = [];
  for (const file of files) {
    let body = read(file);
    if (file.endsWith('.svelte')) {
      body = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
    } else if (path.basename(file) === 'app.css') {
      body = body
        .replace(/:root\s*\{[\s\S]*?\}/, '')
        .replace(/:root\[data-mode="dark"\]\s*\{[\s\S]*?\}/, '');
    }
    body = body
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    body.split('\n').forEach((line, index) => {
      for (const m of line.matchAll(COLOR_LITERAL)) {
        offenders.push(`${path.relative(SRC, file)}:${index + 1} ${m[0]}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `жёстко заданные цвета вне root-токенов: ${offenders.join(', ')}`);
});

test('component style blocks keep margin, padding, and gap on the 4px spacing scale', () => {
  const ALLOWED_PX = new Set([0, 2, 4, 6, 8, 10, 12, 16, 24, 32]);
  const SPACING_DECL = /\b(?:margin|padding)(?:-(?:top|right|bottom|left))?\s*:\s*([^;}]+)|\bgap\s*:\s*([^;}]+)/g;
  const offenders = [];
  for (const file of files) {
    if (!file.endsWith('.svelte')) continue;
    const styleMatch = read(file).match(/<style\b[^>]*>([\s\S]*?)<\/style>/g);
    if (!styleMatch) continue;
    for (const block of styleMatch) {
      const css = block.replace(/<\/?style\b[^>]*>/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      // Inspect individual rules so checkbox micro-alignment stays scoped.
      for (const rule of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
        const selector = rule[1].trim();
        if (selector.includes("input[type='checkbox']")) continue;
        const decls = rule[2];
        for (const m of decls.matchAll(SPACING_DECL)) {
          const val = (m[1] || m[2]).trim();
          for (const lit of val.matchAll(/(-?\d*\.?\d+)(rem|px)\b/g)) {
            const num = Math.abs(parseFloat(lit[1]));
            const px = lit[2] === 'rem' ? Math.round(num * 1600) / 100 : num;
            if (!ALLOWED_PX.has(px)) {
              offenders.push(`${path.relative(SRC, file)} (${selector.slice(0, 40)}): ${lit[0]} (${px}px)`);
            }
          }
        }
      }
    }
  }
  assert.deepEqual(offenders, [], `отступы в <style> вне шкалы: ${offenders.join(', ')}`);
});

test('top-level page views share the desktop page gutter (lg:px-12 lg:py-8)', () => {
  const PAGE_VIEWS = [
    'CloudSettings.svelte',
    'PropertiesView.svelte',
    'AttachmentsView.svelte',
    'FavoritesView.svelte',
    'TemplateManager.svelte',
    'TrashView.svelte',
    'InboxView.svelte',
    'TasksView.svelte',
    'SharedFoldersView.svelte',
    'NoteMap.svelte',
  ];
  const offenders = [];
  for (const name of PAGE_VIEWS) {
    const source = read(path.join(SRC, 'components', name));
    if (!/\blg:px-12\b/.test(source) || !/\blg:py-8\b/.test(source)) {
      offenders.push(name);
    }
  }
  assert.deepEqual(offenders, [], `экраны без единого поля lg:px-12 lg:py-8: ${offenders.join(', ')}`);
});
