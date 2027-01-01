/**
 * Theme-aware note and section color palette.
 *
 * Each theme gets 15 dual-mode colors (2 neutrals + 13 accents covering red,
 * orange, yellow, olive, green, aqua, teal, sky, blue, indigo, purple, plum,
 * and rose). Every color maintains at least 3.0:1 WCAG contrast against BOTH
 * light and dark `bg` and `surface` tokens of its theme, so a single choice
 * stays legible when switching modes.
 */
import { normalizeThemeName } from './themes.js';

export const NOTE_COLORS = {
  washi: [
    '#8e8273',
    '#7d8286',
    '#d14b3e',
    '#cc6a26',
    '#a8801b',
    '#728a2e',
    '#47894f',
    '#4d8f75',
    '#3d7d82',
    '#3a7fa8',
    '#4570b3',
    '#6468b8',
    '#8660b5',
    '#9e6282',
    '#c74a6b',
  ],
  canvas: [
    '#8f8479',
    '#747d8a',
    '#d64550',
    '#ce6b1d',
    '#aa8312',
    '#6d8a22',
    '#358c56',
    '#2c8d84',
    '#288196',
    '#2d7fc4',
    '#446fd4',
    '#6561cf',
    '#8b5ec9',
    '#a856a3',
    '#c94878',
  ],
  fjord: [
    '#8b8178',
    '#778191',
    '#c95863',
    '#c27046',
    '#9f8136',
    '#718a49',
    '#538c67',
    '#4a8c84',
    '#448394',
    '#4881ad',
    '#5877b3',
    '#7072b8',
    '#8c6cb0',
    '#a66494',
    '#bf5a7a',
  ],
  grove: [
    '#8b8375',
    '#74827d',
    '#cc5246',
    '#c66f2b',
    '#a48120',
    '#6d8d31',
    '#498d4b',
    '#3f8d77',
    '#3a838a',
    '#4180ab',
    '#5176b3',
    '#6d6fb5',
    '#8c66a6',
    '#a3608a',
    '#c25275',
  ],
  indigo: [
    '#8f837a',
    '#7a7994',
    '#d44b6b',
    '#cc6f36',
    '#a78124',
    '#738a3b',
    '#478c68',
    '#3f8d85',
    '#3b829e',
    '#427fc2',
    '#5170cc',
    '#7265cf',
    '#945fc4',
    '#b058a6',
    '#c94c84',
  ],
  clay: [
    '#8d7b75',
    '#787e85',
    '#cc4c58',
    '#c56a34',
    '#a37e26',
    '#72883a',
    '#528952',
    '#478a7c',
    '#427f8c',
    '#4a7ca3',
    '#566fa8',
    '#6d68a8',
    '#8f629c',
    '#a65d85',
    '#c24e6e',
  ],
};

const DEFAULT_COLORS = NOTE_COLORS.washi;

/** Color a folder icon starts with, until the user picks another one. */
export const DEFAULT_ICON_COLOR = NOTE_COLORS.washi[0];

/**
 * Return the 15-color dual-mode note palette for the given theme (legacy ids mapped).
 * Falls back to `washi` if the theme is unknown.
 *
 * @param {string} themeName
 * @returns {string[]} array of hex color codes
 */
export function getNoteColorOptions(themeName) {
  return NOTE_COLORS[normalizeThemeName(themeName)] || DEFAULT_COLORS;
}
