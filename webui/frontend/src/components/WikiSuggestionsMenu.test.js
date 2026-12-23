import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test } from 'vitest';
import WikiSuggestionsMenu from './WikiSuggestionsMenu.svelte';
import { locale, uiText } from '../lib/strings.js';

const SUGGESTIONS = [
  { name: 'Welcome', path: 'notes/Welcome.md', duplicate: false },
  { name: 'Welcome', path: 'notes/Work/Welcome.md', duplicate: true },
];

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const events = { pick: [], hover: [] };
  const result = render(WikiSuggestionsMenu, {
    props: {
      suggestions: SUGGESTIONS,
      activeIndex: 1,
      position: { left: 24, top: 80 },
      ...props,
    },
    events: {
      pick: (event) => events.pick.push(event.detail),
      hover: (event) => events.hover.push(event.detail),
    },
  });
  return { ...result, events };
}

test('строки показывают имя, обрезанный путь и бейдж дубля', () => {
  mount();
  const options = screen.getAllByRole('option');
  expect(options).toHaveLength(2);
  expect(options[0].textContent).toContain('Welcome.md');
  expect(options[1].textContent).toContain('Work/Welcome.md');
  expect(options[1].textContent).toContain(uiText.sourceEditor.duplicateNameShort);
  expect(screen.getByRole('listbox').getAttribute('aria-label')).toBe(uiText.sourceEditor.wikiSuggestions);
});

test('активная строка отмечена, меню стоит в переданной позиции', () => {
  mount();
  const options = screen.getAllByRole('option');
  expect(options[0].getAttribute('aria-selected')).toBe('false');
  expect(options[1].getAttribute('aria-selected')).toBe('true');
  const menu = screen.getByRole('listbox');
  expect(menu.style.left).toBe('24px');
  expect(menu.style.top).toBe('80px');
});

test('клик выбирает подсказку, наведение сообщает индекс', async () => {
  const { events } = mount();
  const options = screen.getAllByRole('option');
  // Hover lives on the wrapper span: the kit button does not forward mouseenter.
  await fireEvent.mouseEnter(options[0].parentElement);
  await fireEvent.click(options[1]);
  expect(events.hover).toEqual([0]);
  expect(events.pick).toEqual([SUGGESTIONS[1]]);
});
