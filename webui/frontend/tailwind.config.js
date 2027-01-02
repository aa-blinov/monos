import plugin from 'tailwindcss/plugin';
import monosPreset from '@monos/ui/tailwind-preset';

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./cloud.html",
    "./src/**/*.{svelte,js,ts}",
    "./node_modules/@monos/ui/src/**/*.{svelte,js}"
  ],
  presets: [monosPreset],
  theme: {
    extend: {
      // One corner for every rectangle (DESIGN.md → Corner radius). Change --radius in app.css to change them all.
      borderRadius: { ui: 'var(--radius)' },
      // A bare `transition` moves at the kit's pace too, so a hover here and a hover in a kit part are one gesture.
      transitionDuration: { DEFAULT: 'var(--ui-duration-fast)' },
      transitionTimingFunction: { DEFAULT: 'var(--ui-ease-out)' },
    }
  },
  plugins: [
    // A short screen: a phone on its side, or any screen while the on-screen keyboard is up (keyboard-state.js).
    // The text needs the height, so the header and the toolbar give up their padding there.
    plugin(({ addVariant }) => addVariant('short', ['@media (max-height: 480px)', ':root[data-keyboard] &'])),
  ],
  darkMode: 'class'
}
