import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import { get } from 'svelte/store';
import { markdownToEditorContent } from '../lib/markdown-editor-content.js';
import { markdownTextFromClipboard } from '../lib/rich-editor-clipboard.js';
import { createRichEditorExtensions } from '../lib/richEditorExtensions.js';
import { contentWidthOptions } from '../lib/fonts.js';
import { serve } from '../test/serve.js';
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

test('RichEditor: wiki resolve/suggest не уходят без links.resolve (Cloud runtime)', async () => {
  const { configureVaultRuntime, createCloudRuntime } = await import('../lib/vault/runtime.js');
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
    configureVaultRuntime(createCloudRuntime({ user: { id: 'u' }, vaultId: 'v', capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'links.resolve'] }));
    const control = render(RichEditor, { content, onUpdate: () => {}, linksResolve: true });
    await drive();
    const controlCalls = [...calls];
    control.unmount();

    calls.length = 0;
    configureVaultRuntime(createCloudRuntime({ user: { id: 'u' }, vaultId: 'v', capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'] }));
    render(RichEditor, { content, onUpdate: () => {}, linksResolve: false });
    await drive();
    expect(calls.filter((url) => url.includes('/api/cloud/notes/resolve-link'))).toEqual([]);
    expect(calls.filter((url) => url.includes('/api/cloud/notes/suggest'))).toEqual([]);
    expect(controlCalls.some((url) => url.includes('/api/cloud/notes/resolve-link'))).toBe(true);
  } finally {
    globalThis.fetch = realFetch;
    window.fetch = realFetch;
  }
});

test('RichEditor: attachment activation and paste/drop stay disabled without attachments capability', async () => {
  const { configureVaultRuntime, createCloudRuntime } = await import('../lib/vault/runtime.js');
  const effects = { image: [], document: [], imageClick: [] };
  const props = {
    content: '![diagram](_attachments/diagram.png)\n\n![[Trip.mp4]]',
    notePath: 'notes/Work/Alpha.md',
    linksResolve: false,
    onUpdate: () => {},
    resolveImageSrc: (src) => `/raw/${src}`,
    resolveImagePath: (src) => `notes/Work/${src}`,
    onImageFile: async (file) => { effects.image.push(file.name); return { name: file.name, relativePath: `_attachments/${file.name}` }; },
    onDocumentFile: async (file) => { effects.document.push(file.name); return { name: file.name, relativePath: `_attachments/${file.name}` }; },
  };

  async function drive() {
    const input = screen.getByTestId('rich-editor-input');
    await waitFor(() => expect(document.querySelector('.file-attachment')).toBeTruthy());
    await fireEvent.click(document.querySelector('img[data-attachment-path]'));
    await fireEvent.paste(input, {
      clipboardData: { files: [new File(['image'], 'pixel.png', { type: 'image/png' })], types: ['Files'], getData: () => '' },
    });
    await fireEvent.drop(input, {
      dataTransfer: { files: [new File(['video'], 'movie.mp4', { type: 'video/mp4' })], types: ['Files'], getData: () => '' },
    });
  }

  configureVaultRuntime(createCloudRuntime({
    user: { id: 'u' }, vaultId: 'v',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  render(RichEditor, {
    props: { ...props, attachmentsEnabled: false },
    events: { imageClick: () => effects.imageClick.push('cloud') },
  });
  await drive();
  await new Promise((resolve) => setTimeout(resolve, 30));

  expect(effects.imageClick).toEqual([]);
  expect(effects.image).toEqual([]);
  expect(effects.document).toEqual([]);
});

test('в режиме чтения нажатие на wiki-link открывает заметку и не раскрывает скобки [[...]]', async () => {
  serve({ 'GET /api/cloud/notes/resolve-link': { found: true, id: 'n', path: 'Target Note.md', name: 'Target Note' } });
  const opened = vi.fn();
  render(RichEditor, {
    events: { openNote: (event) => opened(event.detail) },
    props: {
      content: 'See [[Target Note]] here',
      editable: false,
      onUpdate: () => {},
    },
  });
  await waitFor(() => expect(document.querySelector('.wiki-link[data-wiki-target="Target Note"]')).toBeTruthy());
  expect(document.querySelectorAll('.wiki-link-bracket').length).toBeGreaterThanOrEqual(2);
  const linkEl = document.querySelector('.wiki-link[data-wiki-target="Target Note"]');
  await fireEvent.mouseDown(linkEl);
  await fireEvent.mouseUp(linkEl);
  await fireEvent.click(linkEl);
  await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
  expect(opened.mock.calls[0][0].name).toBe('Target Note');
  expect(document.querySelectorAll('.wiki-link-bracket').length).toBeGreaterThanOrEqual(2);
});
