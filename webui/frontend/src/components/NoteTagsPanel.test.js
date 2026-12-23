import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import NoteTagsPanel from './NoteTagsPanel.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const changes = [];
  const result = render(NoteTagsPanel, {
    props: {
      tags: [],
      suggestions: ['suggested'],
      panelClass: 'panel',
      labelClass: 'panel-label',
      focusAction: () => {},
      ...props,
    },
    events: {
      change: (event) => changes.push(event.detail),
    },
  });
  return { ...result, changes };
}

test('пустой список показывает подсказку для пустого поля, непустой — для продолжения', () => {
  const empty = mount();
  expect(screen.getByTestId('property-tags').getAttribute('placeholder')).toBe(uiText.editor.propertyTagsEmpty);
  empty.unmount();
  mount({ tags: ['taken'] });
  expect(screen.getByTestId('property-tags').getAttribute('placeholder')).toBe(uiText.editor.propertyTagsMore);
});

test('новый тег приходится через change, который слушает редактор', async () => {
  const { changes } = mount();
  const input = screen.getByTestId('property-tags');
  await fireEvent.input(input, { target: { value: 'fresh' } });
  await fireEvent.keyDown(input, { key: 'Enter' });
  expect(changes.length).toBeGreaterThan(0);
});

test('фокусное действие применяется к корню панели', () => {
  const focusAction = vi.fn();
  mount({ focusAction });
  expect(focusAction.mock.calls[0][0]).toBe(screen.getByTestId('property-panel'));
});
