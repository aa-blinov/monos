/**
 * Static checks that keep the docs in sync with the codebase.
 *
 * Run from the repo root: `node --test docs/docs-freshness.test.js`
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, basename, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const libDir = join(repoRoot, 'webui/frontend/src/lib');
const libDoc = readFileSync(join(repoRoot, 'docs/LIB.md'), 'utf8');

function listLibModules() {
  const out = [];
  for (const name of readdirSync(libDir)) {
    const full = join(libDir, name);
    if (statSync(full).isDirectory()) {
      // e.g. lib/api/client.js → feature "api/client"
      for (const sub of readdirSync(full)) {
        if (sub.endsWith('.js') && !sub.endsWith('.test.js')) {
          out.push(`${name}/${basename(sub, '.js')}`);
        }
      }
    } else if (name.endsWith('.js') && !name.endsWith('.test.js')) {
      out.push(basename(name, '.js'));
    }
  }
  return out.sort();
}

function existsInLib(relPath) {
  try {
    return statSync(join(libDir, `${relPath}.test.js`)).isFile();
  } catch {
    return false;
  }
}

test('docs/LIB.md существует и не пустой', () => {
  assert.ok(libDoc.length > 1000, 'LIB.md должен содержать реальное описание');
  assert.match(libDoc, /^# `?lib\/`? Module Map/m);
});

test('docs/LIB.md упоминает каждый модуль из lib/ (без учёта .test.js)', () => {
  const modules = listLibModules();
  assert.ok(modules.length > 20, `ожидалось много модулей, нашлось ${modules.length}`);
  // The exact `` `<module>.js` `` entry is required: a bare basename word anywhere in the file
  // (which is how this test used to pass on rows describing modules that do not exist, and on
  // descriptions of modules that do something else entirely) no longer counts as a mention.
  const missing = modules.filter((m) => !libDoc.includes(`\`${m}.js\``));
  assert.equal(
    missing.length,
    0,
    `LIB.md не упоминает модули: ${missing.join(', ')}\n` +
      `Добавь строку в таблицу — иначе новый контрибьютор не найдёт helper.`,
  );
});

test('каждая запись таблицы LIB.md указывает на существующий файл', () => {
  const missing = [];
  for (const line of libDoc.split('\n')) {
    const entry = line.match(/^\| `([^`]+)` \|/)?.[1];
    if (!entry || !entry.endsWith('.js')) continue;
    if (!existsSync(join(libDir, entry))) missing.push(entry);
  }
  assert.deepEqual(missing, [], `LIB.md описывает отсутствующие файлы: ${missing.join(', ')}`);
});

test('docs/API.md совпадает с регистрациями роутов бэкенда', () => {
  const backendDir = join(repoRoot, 'webui', 'backend');
  const registered = new Set();
  const interpolated = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(join(dir, entry.name));
      } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
        const text = readFileSync(join(dir, entry.name), 'utf8');
        const file = relative(backendDir, join(dir, entry.name)).split(sep).join('/');
        // Every quote style: a route registered with double quotes or a plain template literal must
        // not slip past both this extraction and the comparison (they would agree on the omission).
        for (const m of text.matchAll(/\bapp\.(get|post|put|patch|delete|all)\(\s*(['"`])([^'"`$]+)\2/g)) {
          registered.add(`${m[1].toUpperCase()} ${m[3]}|${file}`);
        }
        // An interpolated path cannot be extracted at all: refuse it loudly instead of skipping it.
        for (const m of text.matchAll(/\bapp\.(get|post|put|patch|delete|all)\(\s*`[^`]*\$\{/g)) {
          interpolated.push(`${file}: ${m[0]}`);
        }
      }
    }
  };
  walk(backendDir);
  assert.deepEqual(interpolated, [], 'роут с интерполированным путём в API.md не извлечь: запиши путь литералом');
  const apiDoc = readFileSync(join(repoRoot, 'docs/API.md'), 'utf8');
  // The registering file is compared too: a route that moved files must move its row, or the map lies.
  const listed = new Set([...apiDoc.matchAll(/\| (GET|POST|PUT|PATCH|DELETE|ALL) \| `([^`]+)` \| `([^`]+)` \|/g)].map((m) => `${m[1]} ${m[2]}|${m[3]}`));
  const unlisted = [...registered].filter((route) => !listed.has(route)).sort();
  const phantom = [...listed].filter((route) => !registered.has(route)).sort();
  assert.deepEqual({ unlisted, phantom }, { unlisted: [], phantom: [] }, 'docs/API.md расходится с регистрациями в webui/backend');
});

test('docs/STATE.md называет каждый persisted-стор и верный дефолт contentWidth', () => {
  const state = readFileSync(join(repoRoot, 'docs/STATE.md'), 'utf8');
  const stores = readFileSync(join(libDir, '..', 'stores.js'), 'utf8');
  const keys = [...stores.matchAll(/export const ([A-Za-z]+) = persisted\(/g)].map((m) => m[1]);
  const missing = keys.filter((key) => !state.includes(`\`${key}\``));
  assert.deepEqual(missing, [], `STATE.md не называет persisted-сторы: ${missing.join(', ')}`);
  const widthDefault = stores.match(/persisted\('contentWidth',\s*'([^']+)'/)?.[1];
  assert.ok(widthDefault && state.includes(`| \`contentWidth\` | \`'${widthDefault}'\` |`), 'дефолт contentWidth в STATE.md — из stores.js');
  assert.ok(!state.includes('svelte-spa-router'), 'роутер в STATE.md — lib/router.js, без устаревшего svelte-spa-router');
  // The ephemeral section is checked the same way: every plain writable() store must be named there,
  // so the section cannot keep describing stores that do not exist (it once listed `isMobile` and
  // `route`, which are App.svelte locals) while real ones go unmentioned.
  const ephemeral = [...stores.matchAll(/export const ([A-Za-z]+) = writable\(/g)].map((m) => m[1]);
  const unnamed = ephemeral.filter((key) => !state.includes(`\`${key}\``));
  assert.deepEqual(unnamed, [], `STATE.md не называет ephemeral-сторы: ${unnamed.join(', ')}`);
});

test('версия корневого package-lock.json совпадает с package.json', () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages?.['']?.version, pkg.version, 'подгони packages[""].version в package-lock.json под package.json');
});

test('docs/architecture.md упоминает ключевые системы', () => {
  const arch = readFileSync(join(repoRoot, 'docs/architecture.md'), 'utf8');
  for (const keyword of ['Theme System', 'Internationalization', 'stores.js', 'node:test', 'vitest', 'TDD']) {
    assert.match(arch, new RegExp(keyword, 'i'), `ARCHITECTURE.md должен упоминать «${keyword}»`);
  }
});

test('docs/CONTRIBUTING.md содержит секцию Conventions', () => {
  const contrib = readFileSync(join(repoRoot, 'docs/CONTRIBUTING.md'), 'utf8');
  assert.match(contrib, /^## Conventions/m, 'должна быть секция Conventions');
  assert.match(contrib, /TDD/i, 'должно упоминаться TDD');
  assert.match(contrib, /lib\//, 'должны упоминаться lib helper\'ы');
});

test('docs/STATE.md описывает 3 уровня state', () => {
  const state = readFileSync(join(repoRoot, 'docs/STATE.md'), 'utf8');
  assert.match(state, /Global persisted/i);
  assert.match(state, /Per-Feature/i);
  assert.match(state, /Cross-Feature/i);
  assert.match(state, /persisted\(/, 'должна быть ссылка на persisted() wrapper');
});

test('README ссылается на все docs/ файлы', () => {
  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  for (const doc of ['architecture.md', 'STATE.md', 'LIB.md', 'FRONTMATTER.md', 'CONTRIBUTING.md', 'PUBLISHING.md', 'MCP.md', 'API.md', 'CLOUD-API.md']) {
    assert.ok(
      readme.includes(doc),
      `README.md должен ссылаться на ${doc}`,
    );
  }
});

test('relative paths в тесте корректны', () => {
  // smoke test, чтобы при перемещении теста сразу увидеть поломку
  assert.equal(relative(repoRoot, libDir).split(sep).join('/'), 'webui/frontend/src/lib');
});

test('каждый lib/*.js имеет парный *.test.js (TDD convention)', () => {
  const modules = listLibModules();
  const untested = modules.filter((m) => !existsInLib(m));
  assert.equal(
    untested.length,
    0,
    `Следующие модули в lib/ не имеют парного *.test.js:\n` +
      untested.map((m) => `  - lib/${m}.js`).join('\n') +
      `\nЛибо добавь lib/${untested[0] || 'X'}.test.js, либо вынеси в components/ если модуль Svelte-specific.`,
  );
});
