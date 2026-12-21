import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test } from 'vitest';
import CloudNoteConflictModal from './CloudNoteConflictModal.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  const events = { reload: 0, saveAsCopy: 0, merge: [] };
  const result = render(CloudNoteConflictModal, {
    open: true,
    busy: false,
    error: '',
    latestContent: 'server text',
    localText: 'my dirty text',
    ...props,
  });
  result.component.$on('reload', () => { events.reload += 1; });
  result.component.$on('saveAsCopy', () => { events.saveAsCopy += 1; });
  result.component.$on('merge', (event) => { events.merge.push(event.detail); });
  return { ...result, events };
}

test('три явных действия: reload, save-as-copy, merge; никакого автослияния', async () => {
  const { events } = mount();
  expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy();
  expect(screen.getByText(uiText.editor.cloudConflict.title)).toBeTruthy();

  await fireEvent.click(screen.getByTestId('conflict-reload'));
  expect(events.reload).toBe(1);
  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  expect(events.saveAsCopy).toBe(1);
  expect(events.merge).toEqual([]);
});

test('merge показывает последнюю версию read-only рядом с редактируемым текстом и шлёт его только по submit', async () => {
  const { events } = mount();
  await fireEvent.click(screen.getByTestId('conflict-merge'));

  const latest = screen.getByTestId('conflict-latest');
  expect(latest.textContent).toBe('server text');
  expect(latest.tagName, 'the latest version is read-only').toBe('PRE');

  const merged = screen.getByTestId('conflict-merged-text');
  expect(merged.value, 'the merged text starts from the local text').toBe('my dirty text');
  await fireEvent.input(merged, { target: { value: 'merged by hand' } });
  expect(events.merge, 'nothing is sent while editing').toEqual([]);

  await fireEvent.click(screen.getByTestId('conflict-submit-merge'));
  expect(events.merge).toEqual([{ content: 'merged by hand' }]);
});

test('ошибка показывается локализованно, текст человека остаётся', () => {
  mount({ error: uiText.editor.cloudConflict.loadLatestFailed });
  expect(screen.getByTestId('cloud-conflict-error').textContent).toContain(uiText.editor.cloudConflict.loadLatestFailed);
  expect(screen.getByTestId('conflict-reload')).toBeTruthy();
});

test('русская локаль говорит те же три действия', async () => {
  locale.set('ru');
  mount();
  expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy();
  expect(screen.getByText('Заметка изменилась в другом месте')).toBeTruthy();
  expect(screen.getByTestId('conflict-reload').textContent).toContain('Загрузить последнюю версию');
  expect(screen.getByTestId('conflict-save-copy').textContent).toContain('Сохранить мой текст как копию');
  expect(screen.getByTestId('conflict-merge').textContent).toContain('Слить вручную');
});

test('busy блокирует действия, пока действие в полёте', () => {
  mount({ busy: true });
  expect(screen.getByTestId('conflict-reload').disabled).toBe(true);
  expect(screen.getByTestId('conflict-save-copy').disabled).toBe(true);
  expect(screen.getByTestId('conflict-merge').disabled).toBe(true);
});

test('закрытое модальное окно ничего не рендерит', () => {
  mount({ open: false });
  expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull();
});
