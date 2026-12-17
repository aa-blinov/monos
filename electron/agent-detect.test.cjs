const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter, PassThrough } = require('node:stream');
const { detectAgents, safeCommands } = require('./agent-detect.cjs');

const noFiles = {
  constants: { X_OK: 1 },
  accessSync() { throw new Error('ENOENT'); },
  statSync() { throw new Error('ENOENT'); },
};
const filesIn = (...present) => ({
  constants: { X_OK: 1 },
  accessSync(file) { if (!present.includes(file)) throw new Error('ENOENT'); },
  statSync() { return { isFile: () => true }; },
});
function fakeChild(lines = [], { hang = false } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.kill = () => { child.killed = true; };
  process.nextTick(() => {
    for (const line of lines) child.stdout.write(`${line}\n`);
    if (!hang) {
      child.stdout.end();
      child.emit('close', 0);
    }
  });
  return child;
}
const shellSaying = (...lines) => () => fakeChild(lines);

test('в команду попадают только имена: пробелы, подстановки и пути отсеиваются', () => {
  assert.deepEqual(safeCommands(['claude', 'a b', '$(rm -rf ~)', '../x', 'kiro-cli', 'claude', 5, '']), ['claude', 'kiro-cli']);
  assert.deepEqual(safeCommands('claude'), []);
});

test('оболочка нашла агента — он в ответе, в том порядке, как спросили', async () => {
  const found = await detectAgents(['claude', 'codex', 'aider'], {
    env: { PATH: '' }, shell: '/bin/zsh', platform: 'darwin', home: '/h', fsLike: noFiles,
    spawnImpl: shellSaying('Last login: today', 'MONOS_FOUND:aider', 'MONOS_FOUND:claude'),
  });
  assert.deepEqual(found, ['claude', 'aider']);
});

test('шум оболочки и чужие строки не принимаются за агентов', async () => {
  const found = await detectAgents(['claude'], {
    env: { PATH: '' }, shell: '/bin/zsh', platform: 'darwin', home: '/h', fsLike: noFiles,
    spawnImpl: shellSaying('MONOS_FOUND:evil', 'hello MONOS_FOUND:claude'),
  });
  assert.deepEqual(found, []);
});

test('оболочка упала или зависла — агенты ищутся по папкам PATH', async () => {
  const found = await detectAgents(['claude', 'codex'], {
    env: { PATH: '/opt/x/bin' }, shell: '/bin/zsh', platform: 'darwin', home: '/h',
    fsLike: filesIn(path.join('/opt/x/bin', 'codex')),
    spawnImpl: () => { const child = fakeChild(); process.nextTick(() => child.emit('error', new Error('boom'))); return child; },
  });
  assert.deepEqual(found, ['codex']);
});

test('оболочка не из семейства POSIX не получает скрипт, остаются папки', async () => {
  let asked = false;
  const found = await detectAgents(['claude'], {
    env: { PATH: '/bin' }, shell: '/usr/bin/fish', platform: 'darwin', home: '/h',
    fsLike: filesIn(path.join('/bin', 'claude')),
    spawnImpl: () => { asked = true; },
  });
  assert.equal(asked, false);
  assert.deepEqual(found, ['claude']);
});

test('на Windows ищется по папкам с расширениями, оболочка не спрашивается', async () => {
  let asked = false;
  const found = await detectAgents(['codex'], {
    env: { PATH: 'C:\\bin', APPDATA: 'C:\\a' }, platform: 'win32', home: 'C:\\h',
    fsLike: filesIn(path.join('C:\\bin', 'codex.cmd')),
    spawnImpl: () => { asked = true; },
  });
  assert.equal(asked, false);
  assert.deepEqual(found, ['codex']);
});

test('оболочка, не закрывающая stdout (фоновая задача из rc), не держит ответ дольше бюджета', async () => {
  const hanging = fakeChild(['MONOS_FOUND:claude'], { hang: true });
  const started = Date.now();
  const found = await detectAgents(['claude'], {
    env: { PATH: '' }, shell: '/bin/zsh', platform: 'darwin', home: '/h', fsLike: noFiles,
    spawnImpl: () => hanging, timeoutMs: 60,
  });
  assert.deepEqual(found, ['claude']);
  assert.ok(Date.now() - started < 2000, 'ответ пришёл по таймауту, а не по закрытию потока');
  assert.equal(hanging.killed, true, 'зависшая оболочка убита');
});

test('пустой или негодный запрос — пустой ответ без обращения к оболочке', async () => {
  let asked = false;
  const options = { env: {}, shell: '/bin/zsh', platform: 'darwin', fsLike: noFiles, spawnImpl: () => { asked = true; } };
  assert.deepEqual(await detectAgents([], options), []);
  assert.deepEqual(await detectAgents(['a b'], options), []);
  assert.deepEqual(await detectAgents(undefined, options), []);
  assert.equal(asked, false);
});
