import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test } from 'vitest';
import WikiLinkBar from './WikiLinkBar.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => {
  locale.set('en');
});

function mount(link, props = {}) {
  const result = render(WikiLinkBar, {
    link,
    position: { left: 32, top: 96 },
    ...props,
  });
  const events = { open: [], create: [], external: [] };
  result.component.$on('open', (event) => events.open.push(event.detail));
  result.component.$on('create', (event) => events.create.push(event.detail));
  result.component.$on('external', (event) => events.external.push(event.detail));
  return { ...result, events };
}

test('external: адрес без схемы в подписи, клик сообщает href целиком', async () => {
  const { events } = mount({ target: 'https://example.com/a', status: { kind: 'external', href: 'https://example.com/a' } });
  const bar = screen.getByTestId('wiki-link-bar');
  expect(bar.style.left).toBe('32px');
  expect(bar.style.top).toBe('96px');
  expect(bar.textContent).toContain('example.com/a');
  expect(bar.textContent).not.toContain('https://');
  await fireEvent.click(screen.getByRole('button'));
  expect(events.external).toEqual(['https://example.com/a']);
});

test('found: подпись с именем заметки, клик открывает статус', async () => {
  const status = { kind: 'found', name: 'Welcome', path: 'notes/Welcome.md' };
  const { events } = mount({ target: 'Welcome', status });
  expect(screen.getByTestId('wiki-link-bar').textContent).toContain(uiText.richEditor.wikiLink.open('Welcome'));
  await fireEvent.click(screen.getByRole('button'));
  expect(events.open).toEqual([status]);
});

test('missing: подпись предлагает создать заметку с вычисленным именем', async () => {
  const { events } = mount({ target: 'Fresh Note', status: { kind: 'missing' } });
  expect(screen.getByTestId('wiki-link-bar').textContent).toContain(uiText.richEditor.wikiLink.create('Fresh Note'));
  await fireEvent.click(screen.getByRole('button'));
  expect(events.create).toEqual(['Fresh Note']);
});

test('ambiguous: список совпадений, клик открывает выбранную', async () => {
  const matches = [
    { name: 'Welcome', path: 'notes/Welcome.md' },
    { name: 'Welcome', path: 'notes/Work/Welcome.md' },
  ];
  const { events } = mount({ target: 'Welcome', status: { kind: 'ambiguous', matches } });
  const rows = screen.getAllByRole('button');
  expect(rows).toHaveLength(2);
  expect(rows[1].textContent).toContain('Work/Welcome.md');
  await fireEvent.click(rows[1]);
  expect(events.open).toEqual([matches[1]]);
});
