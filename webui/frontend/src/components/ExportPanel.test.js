import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import ExportPanel from './ExportPanel.svelte';
import { locale, uiText } from '../lib/strings.js';

const FORMATS = [
  { id: 'md', label: 'Markdown', extension: 'md' },
  { id: 'pdf', label: 'PDF', extension: 'pdf' },
];

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const picks = [];
  const result = render(ExportPanel, {
    props: {
      formats: FORMATS,
      exporting: false,
      error: '',
      panelClass: 'panel',
      labelClass: 'panel-label',
      focusAction: () => {},
      ...props,
    },
    events: {
      pick: (event) => picks.push(event.detail),
    },
  });
  return { ...result, picks };
}

test('форматы рисуются с расширениями, клик сообщает pick с id формата', async () => {
  const { picks } = mount();
  expect(screen.getByTestId('export-md')).toBeTruthy();
  expect(screen.getByTestId('export-pdf').textContent).toContain('.pdf');
  await fireEvent.click(screen.getByTestId('export-pdf'));
  expect(picks).toEqual(['pdf']);
});

test('во время экспорта все выборы отключены, ошибка видна в панели', () => {
  mount({ exporting: true, error: 'boom' });
  expect(screen.getByTestId('export-md').disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('boom');
});

test('фокусное действие применяется к корню панели', () => {
  const focusAction = vi.fn();
  mount({ focusAction });
  expect(focusAction.mock.calls[0][0]).toBe(screen.getByTestId('property-panel'));
  expect(screen.getByTestId('property-panel').getAttribute('aria-label')).toBe(uiText.editor.exportLabel);
});
