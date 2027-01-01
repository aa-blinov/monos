import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import SplitMarkdownEditor from './SplitMarkdownEditor.svelte';
import { locale } from '../lib/strings.js';

beforeEach(() => {
  locale.set('ru');
});

test('SplitMarkdownEditor применяет кнопки тулбара и горячие клавиши к Markdown', async () => {
  let latest = 'Привет мир';
  const onChange = vi.fn((e) => { latest = e.detail; });

  const { rerender } = render(SplitMarkdownEditor, {
    props: { body: latest },
    events: { change: onChange },
  });

  const textarea = screen.getByTestId('raw-source');
  textarea.setSelectionRange(0, 6);
  await fireEvent.click(screen.getByTestId('split-tool-bold'));
  expect(latest).toBe('**Привет** мир');
  await rerender({ body: latest });

  textarea.setSelectionRange(0, 0);
  await fireEvent.click(screen.getByTestId('split-tool-h2'));
  expect(latest).toBe('## **Привет** мир');
  await rerender({ body: latest });

  textarea.setSelectionRange(latest.length, latest.length);
  await fireEvent.click(screen.getByTestId('split-tool-task'));
  expect(latest).toBe('- [ ] ## **Привет** мир');
  await rerender({ body: latest });

  textarea.setSelectionRange(latest.length, latest.length);
  await fireEvent.click(screen.getByTestId('split-tool-table'));
  expect(latest).toContain('| Заголовок 1 | Заголовок 2 |');
  await rerender({ body: latest });

  textarea.value = 'слово';
  textarea.setSelectionRange(0, 5);
  await fireEvent.keyDown(textarea, { key: 'i', ctrlKey: true });
  expect(latest).toBe('*слово*');
  await rerender({ body: latest });

  textarea.value = '- первый';
  textarea.setSelectionRange(8, 8);
  await fireEvent.keyDown(textarea, { key: 'Enter' });
  expect(latest).toBe('- первый\n- ');
  await rerender({ body: latest });

  textarea.value = 'пункт';
  textarea.setSelectionRange(0, 0);
  await fireEvent.keyDown(textarea, { key: 'Tab' });
  expect(latest).toBe('  пункт');
});

test('SplitMarkdownEditor рендерит живой предпросмотр и пробрасывает toggleCheckbox', async () => {
  const onToggle = vi.fn();
  render(SplitMarkdownEditor, {
    props: {
      body: [
        '# Идея',
        '',
        'Текст **жирный** и `код` и ==акцент==',
        '',
        '- [ ] Проверить',
        '',
        '> [!tip] Совет',
        '> Всё работает',
        '',
        '| Поле | Значение |',
        '| --- | --- |',
        '| Режим | Split |',
      ].join('\n'),
    },
    events: { toggleCheckbox: onToggle },
  });

  const preview = screen.getByTestId('split-preview');
  expect(preview.querySelector('h1')?.textContent).toBe('Идея');
  expect(preview.querySelector('strong')?.textContent).toBe('жирный');
  expect(preview.querySelector('code')?.textContent).toBe('код');
  expect(preview.querySelector('mark')?.textContent).toBe('акцент');
  expect(preview.querySelector('blockquote.callout.callout-green')).toBeTruthy();
  expect(preview.querySelector('blockquote.callout .callout-title')?.textContent).toBe('Совет');
  expect(preview.querySelector('blockquote.callout')?.textContent).toContain('Всё работает');
  expect(preview.querySelector('table th')?.textContent).toBe('Поле');

  const cb = preview.querySelector('input[type="checkbox"][data-preview-task="0"]');
  expect(cb).toBeTruthy();
  await fireEvent.click(cb);
  expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({
    detail: { index: 0, checked: true },
  }));
});

test('SplitMarkdownEditor поддерживает изменение ширины разделителя и мобильные вкладки', async () => {
  render(SplitMarkdownEditor, {
    props: { body: '# Заголовок' },
  });

  const resizer = screen.getByTestId('split-resizer');
  expect(resizer.getAttribute('aria-valuenow')).toBe('50');
  await fireEvent.keyDown(resizer, { key: 'ArrowRight' });
  expect(resizer.getAttribute('aria-valuenow')).toBe('55');
  await fireEvent.dblClick(resizer);
  expect(resizer.getAttribute('aria-valuenow')).toBe('50');

  const tabPreview = screen.getByTestId('split-tab-preview');
  await fireEvent.click(tabPreview);
  expect(tabPreview.getAttribute('aria-selected')).toBe('true');
});
