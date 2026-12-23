import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import ColorPanel from './ColorPanel.svelte';
import { locale, uiText } from '../lib/strings.js';

const OPTIONS = ['#b8bb26', '#458588'];

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const picks = [];
  const result = render(ColorPanel, {
    props: {
      value: OPTIONS[0],
      options: OPTIONS,
      saving: false,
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

test('свотчи показывают текущий цвет нажатым, «без цвета» — отдельно', () => {
  mount();
  const swatches = screen.getAllByRole('button', { name: new RegExp(uiText.app.board.applyColor(OPTIONS[1]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
  expect(swatches).toHaveLength(1);
  const noColor = screen.getByRole('button', { name: uiText.editor.noColor });
  expect(noColor.getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByRole('button', { name: uiText.app.board.applyColor(OPTIONS[0]) }).getAttribute('aria-pressed')).toBe('true');
});

test('выбор свотча и «без цвета» сообщают pick родителю', async () => {
  const { picks } = mount();
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.applyColor(OPTIONS[1]) }));
  await fireEvent.click(screen.getByRole('button', { name: uiText.editor.noColor }));
  expect(picks).toEqual([OPTIONS[1], '']);
});

test('при сохранении все выборы отключены', () => {
  mount({ saving: true, value: '' });
  expect(screen.getByRole('button', { name: uiText.editor.noColor }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: uiText.app.board.applyColor(OPTIONS[0]) }).disabled).toBe(true);
});

test('фокусное действие применяется к корню панели', () => {
  const focusAction = vi.fn();
  mount({ focusAction });
  expect(focusAction.mock.calls[0][0]).toBe(screen.getByTestId('property-panel'));
});
