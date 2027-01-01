(function () {
  try {
    var LEGACY = {
      gruvbox: 'washi',
      paper: 'washi',
      linen: 'washi',
      sage: 'washi',
      sand: 'washi',
      stone: 'washi',
      github: 'canvas',
      snow: 'canvas',
      obsidian: 'canvas',
      nord: 'fjord',
      slate: 'fjord',
      solarized: 'grove',
      forest: 'grove',
      dracula: 'indigo',
      cobalt: 'indigo',
      midnight: 'indigo',
      catppuccin: 'clay',
      espresso: 'clay',
    };
    var PALETTES = {
      washi: { light: ['#fbf8f1', '#6b6057'], dark: ['#1e1c1a', '#aba191'] },
      canvas: { light: ['#fafbfc', '#5e6775'], dark: ['#13161b', '#9aa5b5'] },
      fjord: { light: ['#f4f6f9', '#57647a'], dark: ['#1b222c', '#9da9bc'] },
      grove: { light: ['#f6f8f2', '#576a5e'], dark: ['#16201c', '#98ae9f'] },
      indigo: { light: ['#f8f7fc', '#5f5a7a'], dark: ['#191826', '#a29dbc'] },
      clay: { light: ['#fbf6f3', '#6e5955'], dark: ['#211a1b', '#b09d97'] },
    };
    var rawTheme = '';
    var rawMode = '';
    var legacyDark = '';
    try {
      rawTheme = window.localStorage.getItem('theme') || '';
      rawMode = window.localStorage.getItem('themeMode') || '';
      legacyDark = window.localStorage.getItem('darkMode') || '';
    } catch (_) {
      /* storage unavailable */
    }
    var mapped = Object.prototype.hasOwnProperty.call(PALETTES, rawTheme)
      ? rawTheme
      : (Object.prototype.hasOwnProperty.call(LEGACY, rawTheme) ? LEGACY[rawTheme] : 'washi');
    var mode = (rawMode === 'dark' || rawMode === 'light' || rawMode === 'system')
      ? rawMode
      : (legacyDark === 'true' ? 'dark' : (legacyDark === 'false' ? 'light' : 'system'));
    var isDark = mode === 'dark'
      ? true
      : (mode === 'light'
          ? false
          : Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches));
    var colors = PALETTES[mapped][isDark ? 'dark' : 'light'];
    var root = document.documentElement;
    root.dataset.theme = mapped;
    root.dataset.mode = isDark ? 'dark' : 'light';
    root.classList.toggle('dark', isDark);
    root.style.backgroundColor = colors[0];
    root.style.color = colors[1];
    root.style.setProperty('--boot-bg', colors[0]);
    root.style.setProperty('--boot-ink', colors[1]);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', colors[0]);
  } catch (_) {
    /* ignore bootstrap errors */
  }
})();
