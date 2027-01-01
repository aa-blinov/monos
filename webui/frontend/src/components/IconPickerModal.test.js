import { render, fireEvent, screen, within } from '@testing-library/svelte';
import { expect, test, vi } from 'vitest';
import IconPickerModal from './IconPickerModal.svelte';
import { Icon, pickerIconMap } from '../lib/tree-icons.js';
import { iconOptions } from '../lib/icons.js';

const colors = ['#a89d8e', '#d14b3e', '#3d7d82'];

test('IconPickerModal показывает превью, переключает вкладки, выбирает цвет и иконку', async () => {
  const onColor = vi.fn();
  const onIcon = vi.fn();
  const onReset = vi.fn();

  render(IconPickerModal, {
    props: {
      colorOptions: colors,
      iconOptions,
      iconMap: pickerIconMap,
      selectedColor: '#d14b3e',
      selectedIcon: 'rocket',
      targetName: 'Проекты',
    },
    events: { color: onColor, icon: onIcon, reset: onReset },
  });

  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByTestId('icon-picker-preview').textContent).toContain('Проекты');
  expect(within(dialog).getByRole('button', { name: 'rocket' }).getAttribute('aria-pressed')).toBe('true');

  await fireEvent.click(within(dialog).getByTestId('icon-picker-color-default'));
  expect(onColor).toHaveBeenCalledWith(expect.objectContaining({ detail: null }));

  await fireEvent.click(within(dialog).getByRole('button', { name: 'palette' }));
  expect(onIcon).toHaveBeenCalledWith(expect.objectContaining({ detail: 'palette' }));

  await fireEvent.click(within(dialog).getByTestId('icon-picker-reset'));
  expect(onReset).toHaveBeenCalledTimes(1);

  await fireEvent.click(within(dialog).getByTestId('icon-picker-tab-emoji'));
  const emojiButtons = within(dialog).getAllByTestId('icon-picker-emoji-option');
  expect(emojiButtons.length).toBe(36);
  await fireEvent.click(emojiButtons[2]);
  expect(onIcon).toHaveBeenLastCalledWith(expect.objectContaining({ detail: emojiButtons[2].textContent.trim() }));
});

test('IconPickerModal открывает вкладку эмодзи при выбранном эмодзи и валидирует ручной ввод', async () => {
  const onIcon = vi.fn();

  render(IconPickerModal, {
    props: {
      colorOptions: colors,
      iconOptions,
      iconMap: pickerIconMap,
      selectedColor: '',
      selectedIcon: '🧘‍♂️',
      targetName: 'Личное',
    },
    events: { icon: onIcon },
  });

  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByTestId('icon-picker-tab-emoji').getAttribute('aria-selected')).toBe('true');
  const input = within(dialog).getByTestId('icon-picker-emoji-input');
  expect(input.value).toBe('🧘‍♂️');

  await fireEvent.input(input, { target: { value: 'plain text' } });
  expect(within(dialog).getByTestId('icon-picker-emoji-hint')).toBeTruthy();
  expect(within(dialog).getByTestId('icon-picker-emoji-apply').disabled).toBe(true);

  await fireEvent.input(input, { target: { value: '👨‍💻' } });
  expect(within(dialog).queryByTestId('icon-picker-emoji-hint')).toBeNull();
  expect(within(dialog).getByTestId('icon-picker-preview').textContent).toContain('👨‍💻');
  await fireEvent.click(within(dialog).getByTestId('icon-picker-emoji-apply'));
  expect(onIcon).toHaveBeenCalledWith(expect.objectContaining({ detail: '👨‍💻' }));
});

test('IconPickerModal в режиме только цвета скрывает превью, вкладки и иконки', () => {
  render(IconPickerModal, {
    props: {
      colorOptions: colors,
      iconOptions,
      iconMap: { rocket: Icon.Rocket },
      selectedColor: '',
      selectedIcon: null,
      targetName: 'Заметка',
      showIcons: false,
    },
  });

  const dialog = screen.getByRole('dialog');
  expect(within(dialog).queryByTestId('icon-picker-preview')).toBeNull();
  expect(within(dialog).queryByTestId('icon-picker-tabs')).toBeNull();
  expect(within(dialog).queryByTestId('icon-picker-reset')).toBeNull();
});
