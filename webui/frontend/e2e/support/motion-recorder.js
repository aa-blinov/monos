/**
 * Records every animation the page really runs (Svelte transitions, CSS transitions, CSS animations and the Web
 * Animations API all end in `document.getAnimations()`), so a spec can ask "what moved after this click, for how
 * long and on which curve" instead of trusting a class name in the markup.
 */
export async function installMotionRecorder(context) {
  await context.addInitScript(() => {
    const seen = new WeakSet();
    window.__motion = [];
    const describe = (el) => {
      if (!el) return '';
      const own = el.closest?.('[data-testid],[role],[id]');
      const id = own?.getAttribute('data-testid') || own?.id || own?.getAttribute('role') || '';
      return `${el.tagName.toLowerCase()}${own === el ? '' : ' in '}[${id}]`;
    };
    const collect = () => {
      for (const animation of document.getAnimations()) {
        if (seen.has(animation)) continue;
        seen.add(animation);
        const effect = animation.effect;
        const timing = effect?.getTiming?.() || {};
        // The placeholder Svelte starts to hold a delay or an `outrostart` has nothing to show.
        if (!timing.duration) continue;
        const frames = effect.getKeyframes?.() || [];
        const props = [...new Set(frames.flatMap((frame) => Object.keys(frame)))]
          .filter((key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key));
        window.__motion.push({
          at: Math.round(performance.now()),
          target: describe(effect.target),
          kind: animation.constructor.name,
          name: animation.animationName || animation.transitionProperty || '',
          duration: Math.round(timing.duration),
          props,
        });
      }
      requestAnimationFrame(collect);
    };
    requestAnimationFrame(collect);
  });
}

/** Runs `action` and returns the animations that began within `settle` ms of it. */
export async function motionOf(page, action, settle = 450) {
  await page.evaluate(() => { window.__motion.length = 0; });
  await action();
  await page.waitForTimeout(settle);
  return page.evaluate(() => window.__motion.slice());
}
