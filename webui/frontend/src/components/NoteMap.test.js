import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import NoteMap from './NoteMap.svelte';
import { clearViewCache } from '../lib/cloud/view-cache.js';
import { locale, uiText } from '../lib/strings.js';
import { navigate } from '../lib/router.js';
import { refuse, serve } from '../test/serve.js';

const GRAPH = 'GET /api/cloud/graph';
const text = uiText.map;
const node = (name, degree = 1) => ({ path: `${name}.md`, title: name, degree });
const graph = { noteCount: 4, orphanCount: 1, nodes: [node('Plan', 2), node('Idea'), node('Memo')], edges: [{ from: 'Plan.md', to: 'Idea.md' }, { from: 'Plan.md', to: 'Memo.md' }, { from: 'Plan.md', to: 'Gone.md' }] };
// A canvas that remembers the words drawn on it.
let drawn;

beforeEach(() => {
  locale.set('en');
  clearViewCache();
  drawn = [];
  const context = new Proxy({ measureText: (value) => ({ width: value.length * 6 }), fillText: (value) => drawn.push(value) }, { get: (target, key) => target[key] ?? (() => {}), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 600 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(clearViewCache);

const open = (events = {}) => render(NoteMap, { events });
const application = () => screen.getByRole('application');
// Where the note in focus stands, as the page itself says it.
const focusAt = () => application().dataset.focusScreen.split(',').map(Number);
const pointer = (type, x, y, extra = {}) => fireEvent(screen.getByTestId('map-canvas'), Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), { pointerId: 1, pointerType: 'mouse', ...extra }));

test('the map counts its notes and the links between them, and draws their names', async () => {
  serve({ [GRAPH]: graph });
  open();
  expect((await screen.findByTestId('map-counts')).textContent.trim()).toBe(text.counts(3, 2));
  await waitFor(() => expect(drawn).toEqual(expect.arrayContaining(['Plan', 'Idea', 'Memo'])));
});

test('a note is found by name, and Enter opens the first one', async () => {
  serve({ [GRAPH]: graph });
  const opened = vi.fn();
  open({ open: (event) => opened(event.detail) });
  await screen.findByTestId('map-counts');
  const field = screen.getByTestId('map-search');
  await fireEvent.input(field, { target: { value: 'zzz' } });
  expect(screen.getByText(text.noMatches)).toBeTruthy();
  await fireEvent.input(field, { target: { value: 'ide' } });
  await fireEvent.click(screen.getByTestId('map-result'));
  await fireEvent.keyDown(field, { key: 'Enter' });
  expect(opened.mock.calls).toEqual([['Idea.md'], ['Idea.md']]);
});

test('opened around a note it stands there, a click on its dot opens it, a drag only moves the map', async () => {
  serve({ [GRAPH]: graph });
  navigate('/map?focus=Plan.md');
  const opened = vi.fn();
  open({ open: (event) => opened(event.detail) });
  expect(await screen.findByText(text.around('Plan'))).toBeTruthy();
  await waitFor(() => expect(application().dataset.focusScreen).toBeTruthy());
  const [x, y] = focusAt();
  await pointer('pointerdown', x, y);
  await pointer('pointermove', x + 40, y + 10);
  await pointer('pointerup', x + 40, y + 10);
  expect(opened).not.toHaveBeenCalled();
  expect(focusAt()).toEqual([x + 40, y + 10]);
  await pointer('pointermove', x + 40, y + 10);
  expect(screen.getByTestId('map-canvas').style.cursor).toBe('pointer');
  await pointer('pointerdown', x + 40, y + 10);
  await pointer('pointerup', x + 40, y + 10);
  expect(opened).toHaveBeenCalledWith('Plan.md');
});

test('the keys and the wheel move and scale it, zero fits it back', async () => {
  serve({ [GRAPH]: graph });
  navigate('/map?focus=Plan.md');
  open();
  await waitFor(() => expect(application().dataset.focusScreen).toBeTruthy());
  const [x, y] = focusAt();
  await fireEvent.keyDown(application(), { key: 'ArrowLeft' });
  await fireEvent.keyDown(application(), { key: 'ArrowUp' });
  expect(focusAt()).toEqual([x + 48, y + 48]);
  await fireEvent.keyDown(application(), { key: 'ArrowRight' });
  await fireEvent.keyDown(application(), { key: 'ArrowDown' });
  expect(focusAt()).toEqual([x, y]);
  for (const key of ['+', '-', '0']) await fireEvent.keyDown(application(), { key });
  const wheel = new WheelEvent('wheel', { deltaY: -200, cancelable: true, bubbles: true, clientX: 10, clientY: 10 });
  const before = focusAt();
  await fireEvent(screen.getByTestId('map-canvas'), wheel);
  expect(wheel.defaultPrevented).toBe(true);
  expect(focusAt()).not.toEqual(before);
});

test('a note without links asked for by the address brings the unlinked ones in', async () => {
  const calls = serve({ [GRAPH]: ({ query }) => (query.orphans === '1' ? { ...graph, nodes: [...graph.nodes, node('Alone', 0)] } : graph) });
  navigate('/map?focus=Alone.md');
  open();
  expect(await screen.findByText(text.around('Alone'))).toBeTruthy();
  expect(calls.map((call) => call.query.orphans)).toEqual(['0', '1']);
});

test('no links yet and a failed load are said in words, and the load can be tried again', async () => {
  let down = true;
  serve({ [GRAPH]: () => (down ? refuse(500, 'no') : { nodes: [], edges: [] }) });
  open();
  expect((await screen.findByRole('alert')).textContent).toContain(text.loadFailed);
  down = false;
  await fireEvent.click(screen.getByRole('button', { name: text.retry }));
  expect(await screen.findByTestId('map-empty')).toBeTruthy();
});
