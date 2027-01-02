import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import NoteTabBar from './NoteTabBar.svelte';
import { openTabs } from '../lib/open-tabs.js';
import { locale } from '../lib/strings.js';

const tabs = [{ id: 'a', path: 'A.md', title: 'A' }, { id: 'b', path: 'B.md', title: 'B' }];
const selected = () => screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-selected'));

beforeEach(() => { locale.set('en'); openTabs.set(tabs); });
afterEach(() => openTabs.set([]));

test('one open note needs no tabs', () => {
  openTabs.set(tabs.slice(0, 1));
  render(NoteTabBar);
  expect(screen.queryByRole('tablist')).toBeNull();
});

test('the open note is the marked tab, by id or by path, and the mark follows it', async () => {
  const view = render(NoteTabBar, { activeId: 'a' });
  expect(selected()).toEqual(['true', 'false']);
  await view.rerender({ activeId: '', activePath: 'notes/B.md' });
  expect(selected()).toEqual(['false', 'true']);
});

test('a tab is chosen by a click or Alt and its number, closed by the cross or the middle button', async () => {
  const select = vi.fn();
  const close = vi.fn();
  render(NoteTabBar, { props: { activeId: 'a' }, events: { select: (e) => select(e.detail.id), close: (e) => close(e.detail.id) } });
  await fireEvent.click(screen.getByRole('tab', { name: 'B' }));
  await fireEvent.keyDown(window, { key: '1', altKey: true });
  await fireEvent.keyDown(window, { key: '1' });
  await fireEvent.keyDown(window, { key: '9', altKey: true });
  await fireEvent.keyDown(window, { key: 'x', altKey: true });
  expect(select.mock.calls).toEqual([['b'], ['a']]);
  await fireEvent.click(screen.getByRole('button', { name: 'Close A' }));
  await fireEvent(screen.getByRole('tab', { name: 'B' }).parentElement, new MouseEvent('auxclick', { button: 1, bubbles: true }));
  expect(close.mock.calls).toEqual([['a'], ['b']]);
});
