// Precompiles @monos/ui (which ships Svelte source) to plain JS for the test runner, once per
// machine instead of once per test worker. Every component test worker otherwise pays the full
// kit compile + execution on first import (~8s of collect for a single panel import). The output
// lands in node_modules/.cache (never committed) and vite.config.js aliases '@monos/ui' there
// under VITEST only — the app build keeps compiling the kit from source as before.
//
// The generated barrel re-exports only what the app and its tests actually import, so a worker
// executes the used subset (~25 of 147 components) instead of the whole kit. A stamp file keyed
// by kit version + svelte version + the used-name set makes repeat runs skip the compile.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const frontend = join(root, 'webui/frontend');
const kitSrc = join(frontend, 'node_modules/@monos/ui/src');
const outDir = join(frontend, 'node_modules/.cache/monos-test-kit');
// The compiler lives with the frontend's dependencies, not the root's.
const { compile } = await import(pathToFileURL(join(frontend, 'node_modules/svelte/src/compiler/index.js')));

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

// name -> { specifier (rewritten), imported: 'default' | <exported name> }
function kitExports() {
  const index = readFileSync(join(kitSrc, 'index.js'), 'utf8');
  const map = new Map();
  for (const match of index.matchAll(/export\s*\{([^}]+)\}\s*from\s*'([^']+)'/g)) {
    const specifier = match[2].replace(/\.svelte$/, '.js');
    for (const part of match[1].split(',').map((p) => p.trim()).filter(Boolean)) {
      const alias = part.match(/^default\s+as\s+(\w+)$/);
      if (alias) map.set(alias[1], { specifier, imported: 'default' });
      else if (/^\w+$/.test(part)) map.set(part, { specifier, imported: part });
    }
  }
  return map;
}

function usedKitNames() {
  const used = new Set();
  const srcDir = join(frontend, 'src');
  for (const file of walk(srcDir)) {
    if (!/\.(js|svelte)$/.test(file)) continue;
    const code = readFileSync(file, 'utf8');
    for (const match of code.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]@monos\/ui['"]/g)) {
      for (const part of match[1].split(',').map((p) => p.trim()).filter(Boolean)) {
        used.add(part.split(/\s+as\s+/)[0].trim());
      }
    }
  }
  return used;
}

const rewrite = (code) => code.replaceAll(".svelte'", ".js'").replaceAll('.svelte"', '.js"');

const exportsMap = kitExports();
const used = [...usedKitNames()].sort();
const missing = used.filter((name) => !exportsMap.has(name));
if (missing.length) {
  console.error(`precompile-test-kit: imported names missing from the kit barrel: ${missing.join(', ')}`);
  process.exit(1);
}

const kitVersion = JSON.parse(readFileSync(join(frontend, 'node_modules/@monos/ui/package.json'), 'utf8')).version;
const svelteVersion = JSON.parse(readFileSync(join(frontend, 'node_modules/svelte/package.json'), 'utf8')).version;
// A content hash over the kit sources, so a kit update that keeps its version string (a git dependency
// does not bump one) still invalidates the cache. vite.config.js recomputes the same hash to decide
// whether a bare `vitest run` may use the cache at all.
function kitHash() {
  const hash = createHash('sha256');
  const files = [...walk(kitSrc)]
    .map((file) => relative(kitSrc, file).split('\\').join('/'))
    .sort();
  for (const rel of files) {
    hash.update(rel);
    hash.update('\0');
    hash.update(readFileSync(join(kitSrc, rel)));
    hash.update('\0');
  }
  return hash.digest('hex');
}
const stamp = JSON.stringify({ kitVersion, svelteVersion, used, kitHash: kitHash() });
const stampPath = join(outDir, 'stamp.json');
if (existsSync(join(outDir, 'index.js')) && existsSync(stampPath) && readFileSync(stampPath, 'utf8') === stamp) {
  console.log(`precompiled @monos/ui for tests: cache fresh (${used.length} used exports)`);
  process.exit(0);
}

let compiled = 0;
let copied = 0;
for (const file of walk(kitSrc)) {
  const rel = relative(kitSrc, file);
  if (rel === 'index.js') continue;
  if (rel.endsWith('.svelte')) {
    const source = readFileSync(file, 'utf8');
    // dev:true to match vite-plugin-svelte under vitest: mixing dev/prod compiled components
    // breaks the $$ parent chain (init reads parent_component.$$).
    const { js } = compile(source, { filename: file, generate: 'client', dev: true });
    const target = join(outDir, rel.replace(/\.svelte$/, '.js'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, rewrite(js.code));
    compiled += 1;
  } else if (rel.endsWith('.js')) {
    const target = join(outDir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, rewrite(readFileSync(file, 'utf8')));
    copied += 1;
  }
}

// Barrel with only the used exports, grouped by source module.
const bySpecifier = new Map();
for (const name of used) {
  const { specifier, imported } = exportsMap.get(name);
  if (!bySpecifier.has(specifier)) bySpecifier.set(specifier, []);
  bySpecifier.get(specifier).push(imported === 'default' ? `default as ${name}` : name);
}
const barrel = [...bySpecifier.entries()]
  .map(([specifier, names]) => `export { ${names.join(', ')} } from '${specifier.startsWith('.') ? specifier : `./${specifier}`}';`)
  .join('\n') + '\n';
writeFileSync(join(outDir, 'index.js'), barrel);
writeFileSync(stampPath, stamp);
console.log(`precompiled @monos/ui for tests: ${compiled} components, ${copied} modules, ${used.length} used exports -> ${outDir}`);
