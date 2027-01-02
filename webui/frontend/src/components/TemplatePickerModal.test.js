import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import TemplatePickerModal from './TemplatePickerModal.svelte';
import { getTemplateCatalog } from '../lib/template-library.js';
import { locale, uiText } from '../lib/strings.js';
import { refuse, serve } from '../test/serve.js';

const text = uiText.sidebar;
const CREATE = 'POST /api/cloud/notes';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const made = ({ body }) => ({ note: { id: ID, path: body.path, name: body.path.split('/').pop().replace('.md', ''), version: 'v1' } });
const title = () => document.getElementById('template-title');
let template;

beforeEach(() => { locale.set('en'); [template] = getTemplateCatalog('en', [], []); });
const use = () => fireEvent.click(screen.getByRole('button', { name: text.useTemplate }));

test('a template is found by words, shown, and becomes a note under the typed name', async () => {
  const calls = serve({ [CREATE]: made });
  const created = vi.fn();
  render(TemplatePickerModal, { props: { directoryList: ['', 'Work'] }, events: { created: (event) => created(event.detail) } });
  const search = document.getElementById('template-search');
  await fireEvent.input(search, { target: { value: 'zzzqqq' } });
  expect(screen.getByText(text.noTemplates)).toBeTruthy();
  await fireEvent.input(search, { target: { value: template.title } });
  await fireEvent.click(screen.getAllByText(template.title)[0]);
  await fireEvent.input(title(), { target: { value: 'Monday' } });
  await use();
  await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
  expect(created.mock.calls[0][0]).toMatchObject({ name: 'Monday', isDir: false });
  expect(calls.of(CREATE)[0].body.path).toMatch(/Monday\.md$/);
});

test('a name that cannot be a file is refused before it is sent', async () => {
  const calls = serve({ [CREATE]: made });
  render(TemplatePickerModal, { initialTemplateId: template.id });
  await fireEvent.input(title(), { target: { value: 'a/b' } });
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: text.useTemplate }).disabled).toBe(true);
  expect(calls).toHaveLength(0);
});

test('a taken name offers a numbered copy, which skips the numbers already used', async () => {
  const taken = new Set(['Plan', 'Plan 2']);
  const calls = serve({ [CREATE]: (call) => (taken.has(call.body.path.split('/').pop().replace('.md', '')) ? refuse(409, 'exists', 'note_exists') : made(call)) });
  const created = vi.fn();
  render(TemplatePickerModal, { props: { initialTemplateId: template.id }, events: { created: (event) => created(event.detail) } });
  await fireEvent.input(title(), { target: { value: 'Plan' } });
  await use();
  expect((await screen.findByRole('alert')).textContent).toContain(text.errors.duplicateNote);
  await fireEvent.click(screen.getByRole('button', { name: text.modals.createNumbered('Plan 2') }));
  await waitFor(() => expect(created.mock.calls[0]?.[0].name).toBe('Plan 3'));
  expect(calls.of(CREATE)).toHaveLength(3);
});

test('a taken name can open the note that has it', async () => {
  const calls = serve({ [CREATE]: ({ body }) => (body.openIfExists ? { note: { id: ID, path: 'Plan.md', name: 'Plan', version: 'v1' } } : refuse(409, 'exists', 'note_exists')) });
  const created = vi.fn();
  render(TemplatePickerModal, { props: { initialTemplateId: template.id }, events: { created: (event) => created(event.detail) } });
  await fireEvent.input(title(), { target: { value: 'Plan' } });
  await use();
  await fireEvent.click(await screen.findByRole('button', { name: text.modals.openExisting }));
  await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
  expect(calls.of(CREATE).map((call) => Boolean(call.body.openIfExists))).toEqual([false, true]);
});

test('the language of the interface changes the suggested name', async () => {
  serve({});
  render(TemplatePickerModal, { initialTemplateId: template.id });
  const before = title().value;
  locale.set('ru');
  await waitFor(() => expect(title().value).not.toBe(before));
});
