import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import { get } from 'svelte/store';
import { markdownToEditorContent } from '../lib/markdown-editor-content.js';
import { markdownTextFromClipboard } from '../lib/rich-editor-clipboard.js';
import { createRichEditorExtensions } from '../lib/richEditorExtensions.js';
import { contentWidthOptions } from '../lib/fonts.js';
import { locale, uiText } from '../lib/strings.js';
import { contentWidth, lineHeight, editorFontSize } from '../stores.js';
import RichEditor from './RichEditor.svelte';

beforeEach(() => {
  locale.set('en');
});

test('RichEditor configures the StarterKit link extension', () => {
  const [starterKit] = createRichEditorExtensions(uiText.richEditor.beginWriting);

  expect(starterKit.name).toBe('starterKit');
  expect(starterKit.options.link).toEqual({ openOnClick: false });
});

test('RichEditor opens slash command menu and executes a command', async () => {
  render(RichEditor, {
    content: '',
    onUpdate: () => {},
  });

  const editorInput = screen.getByTestId('rich-editor-input');
  await fireEvent.keyDown(editorInput, { key: '/' });

  await waitFor(() => expect(screen.getByRole('listbox', {
    name: uiText.richEditor.slashMenuLabel,
  })).toBeTruthy());
  expect(screen.getByRole('option', {
    name: uiText.richEditor.slashCommands.heading1,
  })).toBeTruthy();

  await fireEvent.click(screen.getByRole('option', {
    name: uiText.richEditor.slashCommands.heading1,
  }));

  await waitFor(() => expect(screen.queryByRole('listbox', {
    name: uiText.richEditor.slashMenuLabel,
  })).toBeNull());
});

test('RichEditor keeps scrolling inside the editor body', () => {
  render(RichEditor, {
    content: 'Line one\n\nLine two',
    onUpdate: () => {},
  });

  expect(screen.getByTestId('rich-editor-surface').className).toContain('overflow-hidden');
  expect(screen.getByTestId('rich-editor-input').className).toContain('h-full');
  expect(screen.getByTestId('rich-editor-input').className).toContain('overflow-y-auto');
});

test('RichEditor does not add programmatic content loads to undo history', async () => {
  const onUpdate = vi.fn();
  const { component, rerender } = render(RichEditor, {
    content: '',
    onUpdate,
  });

  const undoButton = screen.getByLabelText(uiText.richEditor.undo);
  await waitFor(() => expect(undoButton.disabled).toBe(true));

  await rerender({ content: 'Loaded **note** body' });

  await waitFor(() => {
    expect(component.getMarkdown()).toContain('Loaded **note** body');
  });
  expect(undoButton.disabled).toBe(true);
  expect(onUpdate).not.toHaveBeenCalled();
});

test('RichEditor shows imported content that contains NUL bytes', async () => {
  const doc = markdownToEditorContent('Imported\u0000 Obsidian\u0000 note\u0000 body');

  expect(JSON.stringify(doc)).toContain('Imported Obsidian note body');
  expect(JSON.stringify(doc)).not.toContain('\\u0000');
});

test('RichEditor converts markdown parser schema names to TipTap schema names', () => {
  const doc = markdownToEditorContent('**Name:** Test  \nNext\n\n---\n\n- one\n- two');
  const serialized = JSON.stringify(doc);

  expect(serialized).toContain('"type":"bold"');
  expect(serialized).toContain('"type":"hardBreak"');
  expect(serialized).toContain('"type":"horizontalRule"');
  expect(serialized).toContain('"type":"bulletList"');
  expect(serialized).toContain('"type":"listItem"');
  expect(serialized).not.toContain('"type":"strong"');
  expect(serialized).not.toContain('"type":"hard_break"');
});

test('RichEditor converts markdown image syntax to image nodes', () => {
  const doc = markdownToEditorContent('Before ![diagram](_attachments/diagram.png) after');
  const imageOnlyDoc = markdownToEditorContent('![image-20260614](_attachments/image-20260614.png)');
  const serialized = JSON.stringify(doc);
  const imageOnlySerialized = JSON.stringify(imageOnlyDoc);

  expect(serialized).toContain('"type":"image"');
  expect(serialized).toContain('"src":"_attachments/diagram.png"');
  expect(serialized).toContain('"alt":"diagram"');
  expect(serialized).not.toContain('![diagram]');
  expect(imageOnlySerialized).toContain('"type":"image"');
  expect(imageOnlySerialized).toContain('"src":"_attachments/image-20260614.png"');
});

test('RichEditor converts markdown pipe tables to TipTap table nodes', () => {
  const doc = markdownToEditorContent('| Name | Value |\n| --- | --- |\n| Alpha | **42** |');
  const serialized = JSON.stringify(doc);

  expect(serialized).toContain('"type":"table"');
  expect(serialized).toContain('"type":"tableHeader"');
  expect(serialized).toContain('"type":"tableCell"');
  expect(serialized).toContain('"type":"bold"');
  expect(serialized).not.toContain('| Name | Value |');
});

test('RichEditor detects markdown clipboard text for paste formatting', () => {
  const markdownClipboard = {
    types: ['text/plain'],
    getData: (type) => type === 'text/plain' ? '# Pasted Title\n\n**Bold** text\n\n- One\n- Two' : '',
  };
  const htmlClipboard = {
    types: ['text/html', 'text/plain'],
    getData: (type) => {
      if (type === 'text/plain') return '# Rendered page title';
      if (type === 'text/html') return '<h1>Rendered page title</h1>';
      return '';
    },
  };

  expect(markdownTextFromClipboard(markdownClipboard)).toContain('# Pasted Title');
  expect(markdownTextFromClipboard(htmlClipboard)).toBe('');
});

test('RichEditor holds the view settings in the panel: width and line spacing', async () => {
  render(RichEditor, {
    content: 'Line one',
    onUpdate: () => {},
  });

  // Настройки вида — в самой панели: «…» появляется только при переполнении, и настройка, доступная
  // лишь из Настроек, до редактора не доходит.
  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.contentWidth }));
  await fireEvent.click(screen.getByRole('menuitemradio', { name: 'Narrow' }));
  expect(get(contentWidth)).toBe('narrow');

  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.lineHeight }));
  await fireEvent.click(screen.getByRole('menuitemradio', { name: 'Compact' }));
  expect(get(lineHeight)).toBe('compact');
});

test('RichEditor changes the size of the note text from the panel', async () => {
  render(RichEditor, {
    content: 'Line one',
    onUpdate: () => {},
  });

  await fireEvent.click(screen.getByRole('button', { name: uiText.richEditor.fontSize }));
  await fireEvent.click(screen.getByRole('menuitemradio', { name: uiText.optionLabels.fontSize.lg }));
  expect(get(editorFontSize)).toBe('lg');
});

test('RichEditor wide content width disables max-width centering', () => {
  const wide = contentWidthOptions.find((option) => option.value === 'wide');

  expect(wide?.value_css).toBe('none');
});

test('RichEditor configures the attachment image extension', () => {
  const extensions = createRichEditorExtensions(uiText.richEditor.beginWriting, {
    resolveImageSrc: (src) => `/raw/${src}`,
    resolveImagePath: (src) => `notes/${src}`,
  });
  const image = extensions.find((extension) => extension.name === 'image');

  expect(image).toBeTruthy();
  expect(image.options.resolveImageSrc('_attachments/image.webp')).toBe('/raw/_attachments/image.webp');
  expect(image.options.resolveImagePath('_attachments/image.webp')).toBe('notes/_attachments/image.webp');
});

test('RichEditor renders attachment image caption without file extension', () => {
  const extensions = createRichEditorExtensions(uiText.richEditor.beginWriting, {
    resolveImageSrc: (src) => `/raw/${src}`,
    resolveImagePath: (src) => `notes/${src}`,
  });
  const image = extensions.find((extension) => extension.name === 'image');
  const html = image.config.renderHTML.call(image, {
    HTMLAttributes: {
      src: '_attachments/image.webp',
      alt: 'image.webp',
    },
  });

  expect(html[0]).toBe('span');
  expect(html[1].class).toBe('editor-image-frame');
  expect(html[2][0]).toBe('img');
  expect(html[2][1]['data-attachment-path']).toBe('notes/_attachments/image.webp');
  expect(html[3]).toEqual(['span', { class: 'editor-image-caption' }, 'image']);
});

test('RichEditor: wiki resolve/suggest не уходят в Local без links.resolve (Cloud runtime)', async () => {
  const { configureVaultRuntime, createCloudRuntime, createLocalRuntime } = await import('../lib/vault/runtime.js');
  const realFetch = globalThis.fetch;
  const calls = [];
  const mock = vi.fn(async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
  });
  globalThis.fetch = mock;
  window.fetch = mock;
  const content = 'See [[Alpha]] and ![[Embed]] here';

  async function drive() {
    const input = screen.getByTestId('rich-editor-input');
    await fireEvent.keyDown(input, { key: 'p' });
    await fireEvent.input(input);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  try {
    // Control: the Local runtime grants links.resolve, so the wiki machinery is live.
    configureVaultRuntime(createLocalRuntime());
    const control = render(RichEditor, { content, onUpdate: () => {} });
    await drive();
    const controlCalls = [...calls];
    control.unmount();

    // Cloud: no links.resolve — no resolve-link or suggest request may fire.
    calls.length = 0;
    configureVaultRuntime(createCloudRuntime({ user: { id: 'u' }, vaultId: 'v', capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'] }));
    render(RichEditor, { content, onUpdate: () => {}, linksResolve: false });
    await drive();
    expect(calls.filter((url) => url.includes('/api/notes/resolve-link'))).toEqual([]);
    expect(calls.filter((url) => url.includes('/api/notes/suggest'))).toEqual([]);
    // The test is only meaningful if the control actually exercised the live resolve path.
    expect(controlCalls.some((url) => url.includes('/api/notes/resolve-link'))).toBe(true);
  } finally {
    globalThis.fetch = realFetch;
    window.fetch = realFetch;
    configureVaultRuntime(createLocalRuntime());
  }
});

test('RichEditor: Cloud attachment activation and paste/drop have zero Local effects (live Local control)', async () => {
  const { configureVaultRuntime, createCloudRuntime, createLocalRuntime } = await import('../lib/vault/runtime.js');
  const realFetch = globalThis.fetch;
  const realWindowFetch = window.fetch;
  const previousMenu = window.monosMenu;
  const previousOpen = window.open;
  const effects = {
    fetch: [], shell: [], window: [], pathForFile: [],
    image: [], document: [], imageClick: [],
  };
  const clearEffects = () => Object.values(effects).forEach((calls) => { calls.length = 0; });
  const fetchMock = async (input, init = {}) => {
    effects.fetch.push({ url: String(input), method: init.method || 'GET' });
    return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
  };
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  window.monosMenu = {
    openPath: async (path) => { effects.shell.push(path); return { ok: true, kind: 'file' }; },
    pathForFile: (file) => { effects.pathForFile.push(file.name); return `/tmp/${file.name}`; },
  };
  window.open = (...args) => { effects.window.push(args); return {}; };

  const props = {
    content: '![diagram](_attachments/diagram.png)\n\n![[Trip.mp4]]',
    notePath: 'notes/Work/Alpha.md',
    linksResolve: false,
    onUpdate: () => {},
    resolveImageSrc: (src) => `/raw/${src}`,
    resolveImagePath: (src) => `notes/Work/${src}`,
    onImageFile: async (file) => {
      effects.image.push(file.name);
      await fetchMock('/api/attachments/image', { method: 'POST' });
      return { name: file.name, relativePath: `_attachments/${file.name}` };
    },
    onDocumentFile: async (file) => {
      effects.document.push(file.name);
      await fetchMock('/api/attachments/document', { method: 'POST' });
      return { name: file.name, relativePath: `_attachments/${file.name}` };
    },
  };

  async function drive() {
    const input = screen.getByTestId('rich-editor-input');
    await waitFor(() => expect(document.querySelector('.file-attachment')).toBeTruthy());
    const image = document.querySelector('img[data-attachment-path]');
    expect(image).toBeTruthy();
    await fireEvent.click(image);
    await fireEvent.click(document.querySelector('.file-attachment'));

    const imageFile = new File(['image'], 'pixel.png', { type: 'image/png' });
    await fireEvent.paste(input, {
      clipboardData: { files: [imageFile], types: ['Files'], getData: () => '' },
    });
    const videoFile = new File(['video'], 'movie.mp4', { type: 'video/mp4' });
    await fireEvent.drop(input, {
      dataTransfer: { files: [videoFile], types: ['Files'], getData: () => '' },
    });
  }

  try {
    // Live control: the same DOM events really reach uploads, image activation and the Local shell.
    configureVaultRuntime(createLocalRuntime());
    const control = render(RichEditor, {
      props: { ...props, attachmentsEnabled: true, localFilesEnabled: true },
      events: { imageClick: () => effects.imageClick.push('local') },
    });
    await drive();
    await waitFor(() => {
      expect(effects.image).toEqual(['pixel.png']);
      expect(effects.document).toEqual(['movie.mp4']);
      expect(effects.imageClick).toEqual(['local']);
      expect(effects.shell.length).toBe(1);
      expect(effects.fetch.map((call) => call.url)).toEqual([
        '/api/attachments/image', '/api/attachments/document',
      ]);
    });
    control.unmount();

    // Cloud keeps the note content rendered, but no attachment/local-file action may cause an effect.
    clearEffects();
    configureVaultRuntime(createCloudRuntime({
      user: { id: 'u' }, vaultId: 'v',
      capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
    }));
    render(RichEditor, {
      props: { ...props, attachmentsEnabled: false, localFilesEnabled: false },
      events: { imageClick: () => effects.imageClick.push('cloud') },
    });
    await drive();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(effects.imageClick, 'image activation does not emit the attachment rename action').toEqual([]);
    expect(effects.image, 'paste cannot upload an image').toEqual([]);
    expect(effects.document, 'drop cannot upload a document').toEqual([]);
    expect(effects.shell, 'file-card activation cannot reach the Local shell').toEqual([]);
    expect(effects.pathForFile, 'drop cannot ask the Local shell for a path').toEqual([]);
    expect(effects.window, 'activation cannot use the browser window fallback').toEqual([]);
    expect(effects.fetch, 'no Local request fires').toEqual([]);
  } finally {
    globalThis.fetch = realFetch;
    window.fetch = realWindowFetch;
    if (previousMenu === undefined) delete window.monosMenu;
    else window.monosMenu = previousMenu;
    window.open = previousOpen;
    configureVaultRuntime(createLocalRuntime());
  }
});
