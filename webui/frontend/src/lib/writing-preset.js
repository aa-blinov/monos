/**
 * Один набор настроек вида для прозы: шрифт с засечками, мера около 65 знаков и обычный интерлиньяж. Одним
 * нажатием из Настроек и из панели над текстом, потому что искать три настройки в разных местах — это не письмо.
 *
 * Модуль ничего не импортирует: ему отдают стор, который надо выставить, поэтому проверка не поднимает ни
 * `svelte/store`, ни localStorage страницы.
 *
 * @typedef {{ fontFamily: string, editorFontSize: string, contentWidth: string, lineHeight: string }} WritingPreset
 * @typedef {{ set: (value: string) => void }} Writable
 */

/** @type {WritingPreset} */
export const WRITING_PRESET = {
  fontFamily: 'Source Serif 4',
  editorFontSize: 'md',
  contentWidth: 'narrow',
  lineHeight: 'normal',
};

/**
 * Выставить пресет в переданные сторы. Ключи пресета и сторы названы одинаково, и это единственное место, где
 * перечислены его части: новая часть появляется здесь, а оба нажатия получают её сами.
 *
 * @param {{ [K in keyof WritingPreset]: Writable }} stores
 */
export function applyWritingPreset(stores) {
  for (const [key, value] of Object.entries(WRITING_PRESET)) {
    stores[key]?.set(value);
  }
}
