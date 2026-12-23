export default {
  compilerOptions: {
    // @monos/ui supports both Svelte 4 and Svelte 5 in legacy mode; silence only
    // Svelte 5's legacy-syntax deprecation notices while keeping all real warnings.
    warningFilter: (warning) => !warning.code.endsWith('_deprecated'),
  },
};
