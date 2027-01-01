const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_CONTENT_CHARS,
  SHORTCUT_CANDIDATES,
  registerQuickCaptureShortcut,
  buildQuickCapturePayload,
  createQuickCaptureController,
} = require('./quick-capture.cjs');

test('registerQuickCaptureShortcut falls back from Alt+Space to CommandOrControl+Shift+Space', () => {
  const attempts = [];
  const chosen = registerQuickCaptureShortcut(
    {
      register(accel) {
        attempts.push(accel);
        return accel === SHORTCUT_CANDIDATES[1];
      },
    },
    () => {},
  );
  assert.deepEqual(attempts, SHORTCUT_CANDIDATES);
  assert.equal(chosen, SHORTCUT_CANDIDATES[1]);
});

test('buildQuickCapturePayload validates empty and oversized input and infers title', () => {
  assert.equal(buildQuickCapturePayload({ title: '', content: '   ' }, 'en').ok, false);
  assert.equal(buildQuickCapturePayload({ content: 'x'.repeat(MAX_CONTENT_CHARS + 1) }, 'ru').ok, false);
  const ok = buildQuickCapturePayload({ content: 'First line\nSecond line', tags: ['#work', ''] }, 'en');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.body, {
    title: 'First line',
    category: '',
    tags: ['work'],
    content: 'First line\nSecond line\n',
  });
});

test('createQuickCaptureController posts to /api/cloud/notes and invokes onNoteCreated', async () => {
  let calledUrl = '';
  let calledInit = null;
  let createdNote = null;
  const controller = createQuickCaptureController({
    BrowserWindow: class {},
    Notification: null,
    session: {
      defaultSession: {
        async fetch(url, init) {
          calledUrl = url;
          calledInit = init;
          return {
            ok: true,
            status: 201,
            async json() { return { note: { id: 'note-1', title: 'Idea' } }; },
          };
        },
      },
    },
    appOriginGetter: () => 'https://monos.blinov.monster',
    localeGetter: () => 'en',
    isMainWindowFocused: () => true,
    onNoteCreated: (data) => { createdNote = data; },
  });
  const res = await controller.submit({ title: 'Idea', content: 'Ship it' });
  assert.equal(res.ok, true);
  assert.equal(calledUrl, 'https://monos.blinov.monster/api/cloud/notes');
  assert.equal(calledInit.method, 'POST');
  assert.equal(calledInit.headers.Origin, 'https://monos.blinov.monster');
  assert.deepEqual(JSON.parse(calledInit.body), {
    title: 'Idea',
    category: '',
    tags: [],
    content: 'Ship it\n',
  });
  assert.deepEqual(createdNote, { note: { id: 'note-1', title: 'Idea' } });
});
