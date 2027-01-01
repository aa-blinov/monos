import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/svelte';
import DictationBar from './DictationBar.svelte';
import { locale } from '../lib/strings.js';

test('idle state renders nothing', () => {
  locale.set('ru');
  render(DictationBar, { state: { status: 'idle', lang: 'auto' } });
  expect(screen.queryByTestId('dictation-bar')).toBeNull();
});

test('downloading state shows progress bar, MB counter, and cancel action', async () => {
  locale.set('ru');
  const onCancel = vi.fn();
  render(DictationBar, {
    state: {
      status: 'downloading',
      lang: 'auto',
      progress: 42,
      downloadedBytes: 15_000_000,
      totalBytes: 36_000_000,
    },
    onCancel,
  });
  expect(screen.getByTestId('dictation-bar').getAttribute('data-status')).toBe('downloading');
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42');
  expect(screen.getByText(/15\.0 из 36\.0 МБ/)).toBeTruthy();
  await fireEvent.click(screen.getByTestId('dictation-cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test('listening state renders live committed and partial text, language switch, insert and cancel', async () => {
  locale.set('ru');
  const onStop = vi.fn();
  const onCancel = vi.fn();
  const onChangeLang = vi.fn();
  render(DictationBar, {
    state: {
      status: 'listening',
      lang: 'auto',
      detectedLang: 'ru',
      committedText: 'Первое предложение.',
      partialText: 'второе',
      fullText: 'Первое предложение. второе',
    },
    onStop,
    onCancel,
    onChangeLang,
  });
  expect(screen.getByTestId('dictation-detected-lang').textContent.trim()).toBe('RU');
  expect(screen.getByTestId('dictation-preview').textContent).toContain('Первое предложение. второе');
  await fireEvent.change(screen.getByTestId('dictation-lang-select'), { target: { value: 'en' } });
  expect(onChangeLang).toHaveBeenCalledWith('en');
  await fireEvent.click(screen.getByTestId('dictation-insert'));
  expect(onStop).toHaveBeenCalledTimes(1);
  await fireEvent.click(screen.getByTestId('dictation-cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test('error state displays localized message with retry and close buttons', async () => {
  locale.set('ru');
  const onRetry = vi.fn();
  const onCancel = vi.fn();
  render(DictationBar, {
    state: {
      status: 'error',
      lang: 'ru',
      errorCode: 'mic_denied',
    },
    onRetry,
    onCancel,
  });
  expect(screen.getByText('Нет доступа к микрофону')).toBeTruthy();
  await fireEvent.click(screen.getByTestId('dictation-retry'));
  expect(onRetry).toHaveBeenCalledTimes(1);
  await fireEvent.click(screen.getByTestId('dictation-close'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});
