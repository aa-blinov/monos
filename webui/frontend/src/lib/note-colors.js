/**
 * Theme-aware note color palette.
 *
 * Each theme gets 10 colors that contrast well in BOTH light and dark modes
 * of that theme (so the user picks a color once and it stays readable when
 * they switch modes). 2 grays + 8 accent colors covering red, orange, yellow,
 * green, aqua/teal, blue, darker blue, and purple.
 */
import { normalizeThemeName } from './themes.js';

export const NOTE_COLORS = {
  washi: [
    '#a89d8e',
    '#8c8071',
    '#d14b3e',
    '#d9722c',
    '#d4a332',
    '#7d9434',
    '#4d8f75',
    '#3d7d82',
    '#355f7d',
    '#9e6282',
  ],
  canvas: [
    '#8e97a4',
    '#6d7684',
    '#d63a47',
    '#d4681c',
    '#c99316',
    '#2b8a52',
    '#1d8a8a',
    '#2c6fe0',
    '#3a52a8',
    '#7e5ad6',
  ],
  fjord: [
    '#8b96a8',
    '#68758a',
    '#c95863',
    '#cc7452',
    '#cfa85f',
    '#608f6e',
    '#4b8f8e',
    '#4d7ca8',
    '#3c5a8a',
    '#866fb0',
  ],
  grove: [
    '#8c9c90',
    '#697c6f',
    '#cf4e40',
    '#cf7824',
    '#c9a028',
    '#4f8f4b',
    '#368a7c',
    '#3d739e',
    '#4d5f99',
    '#8f628a',
  ],
  indigo: [
    '#948fab',
    '#726d8a',
    '#d64568',
    '#d47431',
    '#cfa03c',
    '#3f947c',
    '#3d8ea6',
    '#5e56cc',
    '#464199',
    '#a65ea8',
  ],
  clay: [
    '#a3908a',
    '#826e68',
    '#cf4656',
    '#d16436',
    '#cfa042',
    '#648f5a',
    '#4b8a82',
    '#4c7996',
    '#5b568a',
    '#9c566c',
  ],
};

const DEFAULT_COLORS = NOTE_COLORS.washi;

/** Color a folder icon starts with, until the user picks another one. */
export const DEFAULT_ICON_COLOR = NOTE_COLORS.washi[0];

/**
 * Return the 10-color note palette for the given theme (legacy ids mapped).
 * Falls back to `washi` if the theme is unknown.
 *
 * @param {string} themeName
 * @returns {string[]} array of hex color codes
 */
export function getNoteColorOptions(themeName) {
  return NOTE_COLORS[normalizeThemeName(themeName)] || DEFAULT_COLORS;
}
