import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test } from 'vitest';
import SlashMenu from './SlashMenu.svelte';
import { locale, uiText } from '../lib/strings.js';

const COMMANDS = [
  { id: 'heading1', markdown: '#' },
  { id: 'table', markdown: '' },
];

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const events = { pick: [], hover: [] };
  const result = render(SlashMenu, {
    props: {
      commands: COMMANDS,
      activeIndex: 1,
      position: { left: 40, top: 120 },
      ...props,
    },
    events: {
      pick: (event) => events.pick.push(event.detail),
      hover: (event) => events.hover.push(event.detail),
    },
  });
  return { ...result, events };
}

test('пункты с локализованными именами, markdown-подсказка только где есть шорткат', () => {
  mount();
  const options = screen.getAllByRole('option');
  expect(options).toHaveLength(2);
  expect(options[0].textContent).toContain(uiText.richEditor.slashCommands.heading1);
  expect(options[0].textContent).toContain('#');
  expect(options[1].textContent).toContain(uiText.richEditor.slashCommands.table);
  expect(options[1].querySelector('kbd')).toBeNull();
  expect(screen.getByRole('listbox').getAttribute('aria-label')).toBe(uiText.richEditor.slashMenuLabel);
});

test('активный пункт отмечен aria-selected, меню стоит в переданной позиции', () => {
  mount();
  const options = screen.getAllByRole('option');
  expect(options[0].getAttribute('aria-selected')).toBe('false');
  expect(options[1].getAttribute('aria-selected')).toBe('true');
  const menu = screen.getByRole('listbox');
  expect(menu.style.left).toBe('40px');
  expect(menu.style.top).toBe('120px');
});

test('клик выбирает команду, наведение сообщает индекс', async () => {
  const { events } = mount();
  const options = screen.getAllByRole('option');
  // Hover lives on the wrapper span: the kit button does not forward mouseenter.
  await fireEvent.mouseEnter(options[0].parentElement);
  await fireEvent.click(options[1]);
  expect(events.hover).toEqual([0]);
  expect(events.pick).toEqual([COMMANDS[1]]);
});
