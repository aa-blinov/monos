import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/svelte';
import DictationBar from './DictationBar.svelte';
import { locale } from '../lib/strings.js';

test('idle state renders nothing', () => {
  locale.set('ru');
  render(DictationBar, { state: { status: 'idle', lang: 'auto' } });
  expect(screen.queryByTestId('dictation-bar')).toBeNull();
});

test('downloading state shows compact percentage, progress bar, full MB tooltip, and cancel action', async () => {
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
  expect(screen.getByText('42%')).toBeTruthy();
  expect(screen.getByRole('status').getAttribute('title')).toMatch(/15\.0 из 36\.0 МБ/);
  await fireEvent.click(screen.getByTestId('dictation-cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test('listening state renders compact pill with language menu, done, cancel, and escape guard', async () => {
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
  expect(screen.queryByTestId('dictation-preview')).toBeNull();
  const langBtn = screen.getByTestId('dictation-lang-button');
  expect(langBtn.textContent).toContain('Авто (RU)');
  await fireEvent.click(langBtn);
  const openMenu = await screen.findByTestId('dictation-lang-menu');
  await fireEvent.keyDown(openMenu, { key: 'Escape' });
  expect(onCancel).toHaveBeenCalledTimes(0);
  await fireEvent.click(langBtn);
  const enItem = await screen.findByText('English');
  await fireEvent.click(enItem);
  expect(onChangeLang).toHaveBeenCalledWith('en');
  await fireEvent.click(screen.getByTestId('dictation-done'));
  expect(onStop).toHaveBeenCalledTimes(1);
  await fireEvent.click(screen.getByTestId('dictation-cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(onCancel).toHaveBeenCalledTimes(2);
});

test('error state displays localized message with compact retry and close buttons', async () => {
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
