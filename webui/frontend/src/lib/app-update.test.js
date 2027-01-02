import test from 'node:test';
import assert from 'node:assert/strict';
import { pageIsBusy, pageVersion, watchForUpdate } from './app-update.js';

function fakePage() {
  const win = new EventTarget();
  const doc = new EventTarget();
  let tick;
  Object.assign(doc, { hidden: false, activeElement: null, found: null, querySelector: () => doc.found });
  Object.assign(win, { document: doc, Event, setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => { tick = null; } });
  return { win, doc, tick: () => tick?.() };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function start({ live = 'new', busy = false } = {}) {
  const page = fakePage();
  const state = { time: 0, reloads: 0, busy, live };
  const stop = watchForUpdate({
    current: 'old',
    win: page.win,
    isBusy: () => state.busy,
    liveVersion: async () => { if (state.live instanceof Error) throw state.live; return state.live; },
    reload: () => { state.reloads += 1; },
    now: () => state.time,
  });
  const show = async (hidden) => { page.doc.hidden = hidden; page.doc.dispatchEvent(new Event('visibilitychange')); await settle(); };
  const tick = async () => { page.tick(); await settle(); };
  return { ...page, state, stop, show, tick };
}

test('a hidden page moves to the new version, a page just left does not', async () => {
  const page = start();
  await page.show(true);
  page.state.time = 30_000;
  await page.tick();
  assert.equal(page.state.reloads, 0);
  page.state.time = 90_000;
  await page.tick();
  assert.equal(page.state.reloads, 1);
});

test('coming back after a while loads the new version, a quick glance away does not', async () => {
  const page = start();
  page.state.time = 20_000;
  await page.show(false);
  assert.equal(page.state.reloads, 0);
  page.state.time = 120_000;
  await page.show(false);
  assert.equal(page.state.reloads, 1);
});

test('a visible page waits for ten quiet minutes, and input starts them again', async () => {
  const page = start();
  page.state.time = 9 * 60_000;
  page.win.dispatchEvent(new Event('wheel'));
  page.state.time = 15 * 60_000;
  await page.tick();
  assert.equal(page.state.reloads, 0);
  page.state.time = 20 * 60_000;
  await page.tick();
  assert.equal(page.state.reloads, 1);
});

test('the same version, a failed check and a busy page never reload', async () => {
  for (const options of [{ live: 'old' }, { live: '' }, { live: new Error('offline') }, { busy: true }]) {
    const page = start(options);
    page.state.time = 60 * 60_000;
    await page.tick();
    assert.equal(page.state.reloads, 0);
    page.stop();
  }
});

test('unsaved text, a dialog, a recording and a field in use keep the page', () => {
  const { win, doc } = fakePage();
  assert.equal(pageIsBusy(win), false);
  doc.activeElement = { tagName: 'TEXTAREA' };
  assert.equal(pageIsBusy(win), true);
  doc.activeElement = null;
  doc.found = {};
  assert.equal(pageIsBusy(win), true);
  doc.found = null;
  win.addEventListener('beforeunload', (event) => event.preventDefault());
  assert.equal(pageIsBusy(win), true);
});

test('a page without a build version does not watch', () => {
  assert.equal(pageVersion({ querySelector: () => null }), '');
  assert.equal(typeof watchForUpdate({ current: '', win: null }), 'function');
});
