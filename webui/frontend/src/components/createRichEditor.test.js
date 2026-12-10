import { expect, test, vi } from 'vitest';
import { createRichEditor } from './createRichEditor.js';

function mountEditor(overrides = {}) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createRichEditor({
    placeholder: 'Begin',
    content: '# Title\n\nbody text\n',
    editable: true,
    bodyLabel: 'Note body',
    resolveImageSrc: (src) => src,
    resolveImagePath: () => '',
    onWikiLinkActivate: () => {},
    onUpdate: () => {},
    onSelectionUpdate: () => {},
    onTransaction: () => {},
    onFocus: () => {},
    onBlur: () => {},
    ...overrides,
  });
  editor.mount(element);
  return { editor, element };
}

test('фабрика собирает редактор с содержимым из Markdown и меткой поля', () => {
  const { editor, element } = mountEditor();
  try {
    expect(editor.isEditable).toBe(true);
    expect(element.querySelector('.ProseMirror')?.getAttribute('aria-label')).toBe('Note body');
    expect(editor.getText()).toContain('body text');
    expect(editor.getJSON().content[0].type).toBe('heading');
  } finally {
    editor.destroy();
  }
});

test('editable=false даёт нередактируемый редактор', () => {
  const { editor } = mountEditor({ editable: false });
  try {
    expect(editor.isEditable).toBe(false);
  } finally {
    editor.destroy();
  }
});

test('burst-ввод через handleTextInput разбирает Markdown как вставку', () => {
  const { editor } = mountEditor({ content: 'start\n' });
  try {
    const handled = editor.view.someProp('handleTextInput', (handler) => handler(editor.view, 6, 6, '# Burst\n\nmore\n'));
    expect(handled).toBe(true);
    const types = editor.getJSON().content.map((node) => node.type);
    expect(types).toContain('heading');
  } finally {
    editor.destroy();
  }
});

test('колбэки пробрасываются: onUpdate зовётся после правки', async () => {
  const onUpdate = vi.fn();
  const { editor } = mountEditor({ onUpdate });
  try {
    editor.commands.insertContent(' added');
    expect(onUpdate).toHaveBeenCalled();
    expect(onUpdate.mock.calls[0][0].editor).toBe(editor);
  } finally {
    editor.destroy();
  }
});
