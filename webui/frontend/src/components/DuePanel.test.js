import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import DuePanel from './DuePanel.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const events = { clear: [], pick: [] };
  const result = render(DuePanel, {
    props: {
      value: '',
      invalid: false,
      date: '',
      status: 'none',
      label: '',
      panelClass: 'panel',
      labelClass: 'panel-label',
      focusAction: () => {},
      ...props,
    },
    events: {
      clear: () => events.clear.push(true),
      pick: (event) => events.pick.push(event.detail),
    },
  });
  return { ...result, events };
}

test('панель показывает срок и ошибку разбора, поле помечено aria-invalid', () => {
  mount({ value: '32.13.2026', invalid: true, date: '2026-12-24', status: 'overdue', label: '2 days overdue' });
  const input = screen.getByTestId('property-due');
  expect(input.value).toBe('32.13.2026');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByTestId('due-label').textContent).toContain('2 days overdue');
  expect(screen.getByTestId('due-label').dataset.status).toBe('overdue');
  expect(screen.getByRole('alert').textContent).toContain(uiText.editor.dueInvalid);
});

test('очистка и быстрые дни сообщают выбор родителю', async () => {
  const { events } = mount({ value: '24.12.2026', date: '2026-12-24' });
  await fireEvent.click(screen.getByTestId('clear-due'));
  expect(events.clear).toHaveLength(1);

  const today = new Date();
  const pad = (part) => String(part).padStart(2, '0');
  const iso = (days) => {
    const day = new Date(today);
    day.setDate(day.getDate() + days);
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  };
  const quick = screen.getAllByTestId('due-quick');
  expect(quick[0].getAttribute('aria-pressed')).toBe(dateIsTodayIso() === '2026-12-24' ? 'true' : 'false');
  await fireEvent.click(quick[2]);
  expect(events.pick).toEqual([iso(7)]);
});

function dateIsTodayIso() {
  const day = new Date();
  const pad = (part) => String(part).padStart(2, '0');
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

test('фокусное действие применяется к корню панели', () => {
  const focusAction = vi.fn();
  mount({ focusAction });
  expect(focusAction).toHaveBeenCalledTimes(1);
  expect(focusAction.mock.calls[0][0]).toBe(screen.getByTestId('property-panel'));
});
