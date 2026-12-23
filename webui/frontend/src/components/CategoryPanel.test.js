import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import CategoryPanel from './CategoryPanel.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const events = { open: [], commit: [] };
  const result = render(CategoryPanel, {
    props: {
      value: 'Work',
      suggestions: [{ name: 'Work', count: 3 }, { name: 'Ideas', count: 1 }],
      panelClass: 'panel',
      labelClass: 'panel-label',
      focusAction: () => {},
      ...props,
    },
    events: {
      open: () => events.open.push(true),
      commit: (event) => events.commit.push(event.detail),
    },
  });
  return { ...result, events };
}

test('панель показывает текущую папку и подсказку', () => {
  mount();
  const input = screen.getByTestId('property-category');
  expect(input.value).toBe('Work');
  expect(document.body.textContent).toContain(uiText.editor.folderHint);
});

test('фокус поля сообщает родителю open, выбор варианта — commit', async () => {
  const { events } = mount();
  const input = screen.getByTestId('property-category');
  await fireEvent.focus(input);
  expect(events.open).toHaveLength(1);
  await fireEvent.input(input, { target: { value: 'Ideas' } });
  await fireEvent.keyDown(input, { key: 'Enter' });
  expect(events.commit).toEqual(['Ideas']);
});

test('фокусное действие применяется к корню панели', () => {
  const focusAction = vi.fn();
  mount({ focusAction });
  expect(focusAction.mock.calls[0][0]).toBe(screen.getByTestId('property-panel'));
});
