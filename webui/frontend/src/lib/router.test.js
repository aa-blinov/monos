import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { location, navigate, noteRouteParam, syncLocation, useLocation } from './router.js';

test('noteRouteParam decodes once after /notes/ and returns null otherwise', () => {
  assert.equal(noteRouteParam('/notes/Work/Hello.md'), 'Work/Hello.md');
  assert.equal(noteRouteParam('/notes/%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82.md'), 'Привет.md');
  assert.equal(noteRouteParam('/notes/100%25%20done.md'), '100% done.md');
  assert.equal(noteRouteParam('/notes/a%252Fb.md'), 'a%2Fb.md');
  assert.equal(noteRouteParam('/notes/C%23%20notes.md'), 'C# notes.md');
  assert.equal(noteRouteParam('/notes/'), '');
  assert.equal(noteRouteParam('/notes'), null);
  assert.equal(noteRouteParam('/settings'), null);
  assert.equal(noteRouteParam('/'), null);
  assert.equal(noteRouteParam(null), null);
});

test('useLocation returns the reactive location store', () => {
  assert.equal(useLocation(), location);
});

test('navigate updates location store without window (Node fallback)', () => {
  const prevWindow = globalThis.window;
  delete globalThis.window;
  try {
    syncLocation();
    assert.deepEqual(get(location), { pathname: '/', search: '', hash: '' });

    navigate('/map?focus=Work/Plan.md#top');
    assert.deepEqual(get(location), { pathname: '/map', search: '?focus=Work/Plan.md', hash: '#top' });

    navigate('/help?topic=sync');
    assert.deepEqual(get(location), { pathname: '/help', search: '?topic=sync', hash: '' });

    navigate('/settings#sync', { replace: true });
    assert.deepEqual(get(location), { pathname: '/settings', search: '', hash: '#sync' });

    navigate('/trash');
    assert.deepEqual(get(location), { pathname: '/trash', search: '', hash: '' });
  } finally {
    if (prevWindow !== undefined) globalThis.window = prevWindow;
  }
});

test('navigate and syncLocation drive window.history pushState/replaceState', () => {
  const prevWindow = globalThis.window;
  const calls = [];
  const fakeWindow = {
    location: { pathname: '/', search: '', hash: '' },
    history: {
      pushState(_state, _title, url) {
        calls.push(['push', url]);
        const u = new URL(url, 'http://localhost');
        fakeWindow.location = { pathname: u.pathname, search: u.search, hash: u.hash };
      },
      replaceState(_state, _title, url) {
        calls.push(['replace', url]);
        const u = new URL(url, 'http://localhost');
        fakeWindow.location = { pathname: u.pathname, search: u.search, hash: u.hash };
      },
    },
  };
  globalThis.window = fakeWindow;
  try {
    navigate('/notes/Alpha.md?edit=1#h2');
    assert.deepEqual(calls[0], ['push', '/notes/Alpha.md?edit=1#h2']);
    assert.deepEqual(get(location), { pathname: '/notes/Alpha.md', search: '?edit=1', hash: '#h2' });

    navigate('/favorites', { replace: true });
    assert.deepEqual(calls[1], ['replace', '/favorites']);
    assert.deepEqual(get(location), { pathname: '/favorites', search: '', hash: '' });

    fakeWindow.location = { pathname: '/templates', search: '', hash: '' };
    syncLocation();
    assert.deepEqual(get(location), { pathname: '/templates', search: '', hash: '' });
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
