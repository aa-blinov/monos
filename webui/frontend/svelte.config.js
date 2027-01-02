// The kit writes its overlays' motion as local transitions, which play only when the overlay's own `{#if open}` flips.
// This app mounts a dialog with `open={true}` inside its own `{#if}`, so none of them ever moved: the block that
// changed was one level up. `|global` lets them play whichever block mounts or removes them. Menus and popovers stay
// local on purpose: a global exit would hold a page that is being left.
// ponytail: a source rewrite of three kit files; drop it when @monos/ui ships `|global` there itself.
const KIT_OVERLAY = /@monos[\\/]ui[\\/]src[\\/]components[\\/](Modal|BottomSheet|Drawer)\.svelte$/;

export const globalOverlayMotion = {
  name: 'monos-global-overlay-motion',
  markup({ content, filename = '' }) {
    if (!KIT_OVERLAY.test(filename)) return undefined;
    return { code: content.replace(/\b(in|out):(fade|rise|sheet)\b/g, '$1:$2|global') };
  },
};

export default {
  preprocess: [globalOverlayMotion],
  compilerOptions: {
    // @monos/ui supports both Svelte 4 and Svelte 5 in legacy mode; silence only
    // Svelte 5's legacy-syntax deprecation notices while keeping all real warnings.
    warningFilter: (warning) => !warning.code.endsWith('_deprecated'),
  },
};
