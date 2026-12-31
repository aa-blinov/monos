export const UI_FONT_FAMILY = "'Manrope', 'Golos Text', system-ui, -apple-system, 'Segoe UI', sans-serif";

export const fontOptions = [
  // Self-hosted variable families (public/fonts): Latin and Cyrillic.
  { name: 'Golos Text', family: "'Golos Text', system-ui, -apple-system, 'Segoe UI', sans-serif", category: 'sans' },
  { name: 'Manrope', family: "'Manrope', system-ui, -apple-system, 'Segoe UI', sans-serif", category: 'sans' },
  { name: 'Source Serif 4', family: "'Source Serif 4', Georgia, 'Times New Roman', serif", category: 'serif' },
  { name: 'IBM Plex Sans', family: "'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif", category: 'sans' },
  { name: 'JetBrains Mono', family: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", category: 'mono' },
  // The system's own interface font (San Francisco on a Mac, Segoe UI on Windows): nothing to load, native look.
  { name: 'System', family: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif', category: 'system' },
];

export const DEFAULT_FONT = 'Golos Text';

// Legacy and removed unbundled font names mapped to self-hosted equivalents so saved preferences stay valid.
const LEGACY_FONTS = {
  'Medeo Mono': 'JetBrains Mono',
  'Fira Code': 'JetBrains Mono',
  'Medeo Sans': 'Golos Text',
  Inter: 'Golos Text',
  Roboto: 'Golos Text',
  'Fira Sans': 'Golos Text',
  'PT Sans': 'Golos Text',
  'Noto Sans': 'Golos Text',
  'Medeo Pixel': 'Source Serif 4',
  Georgia: 'Source Serif 4',
  'PT Serif': 'Source Serif 4',
  'IBM Plex Serif': 'Source Serif 4',
};

export function currentFontName(name) {
  return Object.hasOwn(LEGACY_FONTS, name) ? LEGACY_FONTS[name] : name;
}

export const fontSizeOptions = [
  { name: 'Small', value: 'small', base: '14px' },
  { name: 'Medium', value: 'medium', base: '16px' },
  { name: 'Large', value: 'large', base: '18px' },
  { name: 'Extra Large', value: 'xlarge', base: '20px' },
];

export const lineHeightOptions = [
  { name: 'Compact', value: 'compact', value_css: '1.3' },
  { name: 'Cozy', value: 'cozy', value_css: '1.45' },
  { name: 'Normal', value: 'normal', value_css: '1.625' },
  { name: 'Spaced', value: 'spaced', value_css: '1.8' },
  { name: 'Relaxed', value: 'relaxed', value_css: '2.0' },
];

export const contentWidthOptions = [
  { name: 'Narrow', value: 'narrow', value_css: '34rem' },
  { name: 'Snug', value: 'snug', value_css: '46rem' },
  { name: 'Medium', value: 'medium', value_css: '60rem' },
  { name: 'Broad', value: 'broad', value_css: '78rem' },
  { name: 'Wide', value: 'wide', value_css: 'none' },
];

export const editorFontSizeOptions = [
  { name: 'XS', value: 'xs', base: '13px' },
  { name: 'Sm', value: 'sm', base: '14px' },
  { name: 'Md', value: 'md', base: '16px' },
  { name: 'Lg', value: 'lg', base: '18px' },
  { name: 'XL', value: 'xl', base: '20px' },
];
