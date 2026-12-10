import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import RelatedPanel from './RelatedPanel.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => {
  locale.set('en');
});

const ITEMS = [
  { path: 'notes/Both.md', name: 'Both', relation: 'both' },
  { path: 'notes/Out.md', name: 'Out', relation: 'out' },
  { path: 'notes/In.md', name: 'In', relation: 'in' },
];
const GRAPH = {
  nodes: [
    { path: 'notes/Here.md', title: 'Here', x: 60, y: 60, center: true },
    { path: 'notes/Both.md', title: 'Both', x: 150, y: 40, center: false },
  ],
  edges: [{ from: 'notes/Here.md', to: 'notes/Both.md', x1: 60, y1: 60, x2: 150, y2: 40 }],
};
const MENTIONS = [{ path: 'notes/Mention.md', title: 'Mention', phrase: 'Here' }];

function mount(props = {}) {
  const result = render(RelatedPanel, {
    items: ITEMS,
    missing: ['Ghost'],
    graph: GRAPH,
    mentions: MENTIONS,
    mentionFailed: false,
    panelClass: 'panel',
    labelClass: 'panel-label',
    focusAction: () => {},
    ...props,
  });
  const events = { open: [], linkmention: [], showmap: [] };
  result.component.$on('open', (event) => events.open.push(event.detail));
  result.component.$on('linkmention', (event) => events.linkmention.push(event.detail));
  result.component.$on('showmap', () => events.showmap.push(true));
  return { ...result, events };
}

test('строки связей показывают тип связи и открывают заметку по клику', async () => {
  const { events } = mount();
  const rows = screen.getAllByTestId('related-row');
  expect(rows).toHaveLength(3);
  expect(rows[0].dataset.relation).toBe('both');
  expect(rows[0].textContent).toContain(uiText.editor.relationBoth);
  expect(rows[1].textContent).toContain(uiText.editor.relationOut);
  expect(rows[2].textContent).toContain(uiText.editor.relationIn);
  await fireEvent.click(rows[0]);
  expect(events.open).toEqual([{ path: 'notes/Both.md', name: 'Both' }]);
  expect(screen.getByTestId('related-missing').textContent).toContain('Ghost');
});

test('граф рисует узлы и по клику открывает заметку соседом', async () => {
  const { events } = mount();
  expect(screen.getByTestId('local-graph')).toBeTruthy();
  await fireEvent.click(screen.getByTestId('local-graph-node'));
  expect(events.open).toEqual([{ path: 'notes/Both.md', name: 'Both' }]);
});

test('упоминания и кнопка карты сообщают родителю; ошибка видна при mentionFailed', async () => {
  const { events } = mount({ mentionFailed: true });
  expect(screen.getByRole('status').textContent).toContain(uiText.editor.linkMentionFailed);
  await fireEvent.click(screen.getByTestId('link-mention-button'));
  expect(events.linkmention).toEqual([MENTIONS[0]]);
  await fireEvent.click(screen.getByTestId('show-on-map'));
  expect(events.showmap).toHaveLength(1);
});

test('фокусное действие применяется к корню панели', () => {
  const focusAction = vi.fn();
  mount({ focusAction });
  expect(focusAction.mock.calls[0][0]).toBe(screen.getByTestId('property-panel'));
});
