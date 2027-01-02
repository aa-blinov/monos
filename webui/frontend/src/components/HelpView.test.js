import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import HelpView from './HelpView.svelte';
import { helpSections } from '../lib/help-content.js';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => locale.set('en'));

test('every section and topic of the Help is on the page, in both languages', async () => {
  const view = render(HelpView);
  for (const lang of ['en', 'ru']) {
    locale.set(lang);
    await waitFor(() => expect(view.container.querySelectorAll('article.help-item')).toHaveLength(helpSections(lang).flatMap((section) => section.items).length));
    expect(screen.getAllByTestId('help-section')).toHaveLength(helpSections(lang).length);
  }
});

test('the search marks the words it found, and a result opens its topic with an address', async () => {
  render(HelpView);
  const field = screen.getByTestId('help-search');
  await fireEvent.input(field, { target: { value: 'template' } });
  const results = screen.getByTestId('help-results');
  expect(results.querySelector('mark').textContent.toLowerCase()).toBe('template');
  await fireEvent.click(results.querySelector('button'));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('topic')).toMatch(/^[\w-]+\/[\w-]+$/));
  expect(screen.queryByTestId('help-results')).toBeNull();
  expect(document.querySelectorAll('.help-flash')).toHaveLength(1);
});

test('nothing found says so, and Escape brings the topics back', async () => {
  render(HelpView);
  await fireEvent.input(screen.getByTestId('help-search'), { target: { value: 'qqqzzz <b>' } });
  expect(screen.getByText(uiText.help.nothing)).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe(uiText.help.found(0));
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByText(uiText.help.nothing)).toBeNull();
});

test('a link to a topic opens on it, an unknown one opens the page', async () => {
  const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
  const section = helpSections('en')[1];
  window.history.replaceState({}, '', `/help?topic=${section.id}/${section.items[0].id}`);
  const view = render(HelpView);
  await waitFor(() => expect(scrolled.mock.contexts[0].id).toBe(`help-${section.id}-${section.items[0].id}`));
  expect(screen.getAllByTestId('help-section')[1].getAttribute('aria-current')).toBe('true');
  view.unmount();
  scrolled.mockClear();
  window.history.replaceState({}, '', '/help?topic=gone');
  render(HelpView);
  expect(screen.getAllByTestId('help-section')[0].getAttribute('aria-current')).toBe('true');
  expect(scrolled).not.toHaveBeenCalled();
});
