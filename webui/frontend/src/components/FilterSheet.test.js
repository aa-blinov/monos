import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { expect, test, vi } from 'vitest';
import FilterSheet from './FilterSheet.svelte';

test('FilterSheet renders portaled dialog when open and handles reset and done', async () => {
  const onReset = vi.fn();
  const onClose = vi.fn();
  render(FilterSheet, {
    props: {
      open: true,
      title: 'Filters and view',
      canReset: true,
      testId: 'sample-sheet',
      resetLabel: 'Reset',
      doneLabel: 'Done',
    },
    events: { reset: onReset, close: onClose },
  });

  expect(screen.getByRole('dialog', { name: 'Filters and view' })).toBeTruthy();
  expect(screen.getByTestId('sample-sheet')).toBeTruthy();

  await fireEvent.click(screen.getByTestId('sample-sheet-reset'));
  expect(onReset).toHaveBeenCalledTimes(1);

  await fireEvent.click(screen.getByTestId('sample-sheet-done'));
  expect(onClose).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByTestId('sample-sheet')).toBeNull());
});

test('FilterSheet hides reset when canReset is false and closes on Escape', async () => {
  const onClose = vi.fn();
  render(FilterSheet, {
    props: {
      open: true,
      title: 'Tasks filter',
      canReset: false,
      testId: 'tasks-sheet',
      doneLabel: 'Done',
    },
    events: { close: onClose },
  });

  expect(screen.queryByTestId('tasks-sheet-reset')).toBeNull();
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByTestId('tasks-sheet')).toBeNull());
});
