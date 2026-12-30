import fs from 'node:fs';
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, expect, test, vi } from 'vitest';
import TitleBar from './TitleBar.svelte';

afterEach(() => {
  cleanup();
  delete window.monosWindow;
});

function mount(bridge, props = { title: 'CV — Monos' }) {
  if (bridge) window.monosWindow = bridge;
  return render(TitleBar, props);
}

test('в браузере полосы нет', async () => {
  await mount(null);
  expect(screen.queryByTestId('title-bar')).toBeNull();
  expect(document.documentElement.dataset.customTitlebar).toBeUndefined();
});

test('на Linux окно держит рамку системы, полосы нет', async () => {
  await mount({ platform: 'linux', customTitleBar: false });
  expect(screen.queryByTestId('title-bar')).toBeNull();
  expect(document.documentElement.dataset.customTitlebar).toBeUndefined();
});

test('на macOS в интегрированном режиме отдельной полосы нет, флаги и fullscreen обновляются и чистятся', async () => {
  let fireFullScreen;
  const view = await mount({
    platform: 'darwin',
    customTitleBar: true,
    onFullScreen: (cb) => {
      fireFullScreen = cb;
      return () => {};
    },
  });
  expect(screen.queryByTestId('title-bar')).toBeNull();
  expect(document.documentElement.dataset.customTitlebar).toBe('darwin');
  expect(document.documentElement.dataset.windowFullscreen).toBeUndefined();

  fireFullScreen(true);
  expect(document.documentElement.dataset.windowFullscreen).toBe('true');

  fireFullScreen(false);
  expect(document.documentElement.dataset.windowFullscreen).toBeUndefined();

  view.unmount();
  expect(document.documentElement.dataset.customTitlebar).toBeUndefined();
  expect(document.documentElement.dataset.windowFullscreen).toBeUndefined();
});

test('на Windows в интегрированном режиме цвет кнопок системы берётся с палитры страницы', async () => {
  const setTitleBarColors = vi.fn();
  await mount({ platform: 'win32', customTitleBar: true, setTitleBarColors, onFullScreen: () => () => {} });
  expect(screen.queryByTestId('title-bar')).toBeNull();
  expect(document.documentElement.dataset.customTitlebar).toBe('win32');
  expect(setTitleBarColors).toHaveBeenCalledTimes(1);
  const colors = setTitleBarColors.mock.calls[0][0];
  expect(Object.keys(colors).sort()).toEqual(['color', 'symbolColor']);
});

test('standalone-полоса тянет окно без рамки и без кнопок', async () => {
  await mount({ platform: 'darwin', customTitleBar: true, onFullScreen: () => () => {} }, { standalone: true });
  const bar = screen.getByTestId('title-bar');
  expect(bar.dataset.platform).toBe('darwin');
  const source = fs.readFileSync('src/components/TitleBar.svelte', 'utf8');
  expect(source).toContain('-webkit-app-region: drag');
  expect(source).not.toContain('<button');
});
