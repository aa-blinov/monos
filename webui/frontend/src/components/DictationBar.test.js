import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/svelte';
import DictationBar from './DictationBar.svelte';
import { locale } from '../lib/strings.js';

test('idle state renders nothing', () => {
  locale.set('ru');
  render(DictationBar, { state: { status: 'idle', lang: 'auto' } });
  expect(screen.queryByTestId('dictation-bar')).toBeNull();
});

test('downloading state shows visible model/language label, progress bar, full MB tooltip, and cancel action', async () => {
  locale.set('ru');
  const onCancel = vi.fn();
  const { rerender } = render(DictationBar, {
    state: {
      status: 'downloading',
      lang: 'auto',
      downloadingLang: '',
      progress: 42,
      downloadedBytes: 15_000_000,
      totalBytes: 36_000_000,
    },
    onCancel,
  });
  expect(screen.getByTestId('dictation-bar').getAttribute('data-status')).toBe('downloading');
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42');
  expect(screen.getByText('Модель 42%')).toBeTruthy();
  expect(screen.getByRole('status').getAttribute('title')).toMatch(/15\.0 из 36\.0 МБ/);
  await rerender({
    state: {
      status: 'downloading',
      lang: 'de',
      downloadingLang: 'de',
      progress: 65,
      downloadedBytes: 21_000_000,
      totalBytes: 32_274_593,
    },
    onCancel,
  });
  expect(screen.getByText('DE 65%')).toBeTruthy();
  await fireEvent.click(screen.getByTestId('dictation-cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test('loading and finalizing states show clear visible short labels', async () => {
  locale.set('ru');
  const { rerender } = render(DictationBar, {
    state: { status: 'loading', lang: 'ru' },
  });
  expect(screen.getByText('Запуск…')).toBeTruthy();
  expect(screen.getByTestId('dictation-cancel')).toBeTruthy();
  await rerender({ state: { status: 'finalizing', lang: 'ru' } });
  expect(screen.getByText('Обработка…')).toBeTruthy();
  expect(screen.queryByTestId('dictation-cancel')).toBeNull();
});

test('listening state renders borderless multilingual menu, silent mic notice, and escape guard', async () => {
  locale.set('ru');
  const onStop = vi.fn();
  const onCancel = vi.fn();
  const onChangeLang = vi.fn();
  const { rerender } = render(DictationBar, {
    state: {
      status: 'listening',
      lang: 'auto',
      detectedLang: 'ru',
      audioLevel: 0.6,
      micSilent: false,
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
  const deItem = await screen.findByText('Deutsch');
  await fireEvent.click(deItem);
  expect(onChangeLang).toHaveBeenCalledWith('de');

  await rerender({
    state: {
      status: 'listening',
      lang: 'de',
      audioLevel: 0,
      micSilent: true,
    },
    onStop,
    onCancel,
    onChangeLang,
  });
  expect(screen.getByText('Нет звука')).toBeTruthy();

  await fireEvent.click(screen.getByTestId('dictation-done'));
  expect(onStop).toHaveBeenCalledTimes(1);
  await fireEvent.click(screen.getByTestId('dictation-cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(onCancel).toHaveBeenCalledTimes(2);
});

test('error state maps mic_denied, webview_mic, offline, mic_missing, and mic_busy with retry and close buttons', async () => {
  locale.set('ru');
  const onRetry = vi.fn();
  const onCancel = vi.fn();
  const { rerender } = render(DictationBar, {
    state: { status: 'error', lang: 'ru', errorCode: 'mic_denied' },
    onRetry,
    onCancel,
  });
  expect(screen.getByText('Нет доступа к микрофону')).toBeTruthy();
  await rerender({ state: { status: 'error', lang: 'ru', errorCode: 'webview_mic' }, onRetry, onCancel });
  expect(screen.getByText('Откройте в браузере для микрофона')).toBeTruthy();
  await rerender({ state: { status: 'error', lang: 'ru', errorCode: 'offline' }, onRetry, onCancel });
  expect(screen.getByText('Нет сети для загрузки модели')).toBeTruthy();
  await rerender({ state: { status: 'error', lang: 'ru', errorCode: 'mic_missing' }, onRetry, onCancel });
  expect(screen.getByText('Микрофон не найден')).toBeTruthy();
  await rerender({ state: { status: 'error', lang: 'ru', errorCode: 'mic_busy' }, onRetry, onCancel });
  expect(screen.getByText('Микрофон занят другим приложением')).toBeTruthy();
  await fireEvent.click(screen.getByTestId('dictation-retry'));
  expect(onRetry).toHaveBeenCalledTimes(1);
  await fireEvent.click(screen.getByTestId('dictation-close'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test('bar layout renders visible status with compact MB size, full done text, and upward menu placement', async () => {
  locale.set('ru');
  const { rerender } = render(DictationBar, {
    layout: 'bar',
    menuPlacement: 'top',
    state: {
      status: 'downloading',
      lang: 'auto',
      progress: 42,
      downloadedBytes: 15_000_000,
      totalBytes: 36_000_000,
    },
  });
  expect(screen.getByTestId('dictation-bar').getAttribute('data-layout')).toBe('bar');
  expect(screen.getByText('Модель 42%')).toBeTruthy();
  expect(screen.getByText('(15/36 МБ)')).toBeTruthy();

  await rerender({
    layout: 'bar',
    menuPlacement: 'top',
    state: {
      status: 'listening',
      lang: 'ru',
      audioLevel: 0.4,
      micSilent: false,
    },
  });
  expect(screen.getByText('Слушаю')).toBeTruthy();
  expect(screen.getByText('Готово')).toBeTruthy();
  await fireEvent.click(screen.getByTestId('dictation-lang-button'));
  const menu = await screen.findByTestId('dictation-lang-menu');
  expect(menu.className).toContain('bottom-full');
});
