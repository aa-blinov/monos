let cachedKatex = null;
let loadPromise = null;

/**
 * Returns the cached KaTeX module synchronously if it has already resolved.
 */
export function getKatexSync() {
  return cachedKatex;
}

/**
 * Lazily loads KaTeX together with its stylesheet on first math usage.
 * Resets the cached promise on failure so a transient error can be retried.
 */
export function loadKatex() {
  if (cachedKatex) return Promise.resolve(cachedKatex);
  if (!loadPromise) {
    loadPromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ])
      .then(([mod]) => {
        const katex = mod?.default || mod;
        cachedKatex = katex;
        return katex;
      })
      .catch((err) => {
        loadPromise = null;
        throw err;
      });
  }
  return loadPromise;
}

export const getKatex = loadKatex;
