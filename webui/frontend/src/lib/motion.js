/**
 * The app's one door to motion. Everything that appears, leaves, opens or changes places moves with the kit's helpers
 * (`@monos/ui/motion`) or with the classes in app.css that read the same tokens, so the whole product has one rhythm:
 *
 *   pop       a menu or a popover growing out of what opened it
 *   rise      a dialog
 *   fade      a backdrop, a row of a list, a toast leaving
 *   collapse  a disclosure, a tree branch, a banner that takes room in the flow
 *   listFlip  rows and cards gliding to their new places
 *   sidePanel a column beside the page; on a phone the same panel is a sheet from the edge
 *
 * Write `in:` and `out:` in pairs, never `transition:` (the kit's helpers ask for the direction), and no component
 * brings its own duration, curve or keyframes: motion.test.js fails on one that does. Every helper is instant under
 * `prefers-reduced-motion`.
 */
import { fade, sheet } from '@monos/ui/motion';

export { collapse, createIndicator, fade, listFlip, pop, rise } from '@monos/ui/motion';

/** A mark that answers a press in its own place: a tick in a checkbox, a filled star. */
export const MARK = { side: 'center', distance: 0, scale: 0.6 };

/** A place inside a page (a folder on the board): it arrives as a page does, without a dialog's growth. */
export const PAGE = { scale: 1 };

/** A toast arriving from the foot of the page. */
export const TOAST = { side: 'top', distance: 8 };

/** The side of its trigger a property panel stands on: the note's footer opens it upward, the header downward. */
export function panelSide(panelClass = '') {
  return /(^|\s)bottom-full(\s|$)/.test(panelClass) ? 'top' : 'bottom';
}

/** A column beside the page fades in; where it covers the page (a phone) it slides in from the edge it belongs to. */
export function sidePanel(node, { side = 'right', query = '(max-width: 767px)' } = {}, options = {}) {
  const covers = typeof window !== 'undefined' && Boolean(window.matchMedia?.(query)?.matches);
  return covers ? sheet(node, { side }, options) : fade(node, {}, options);
}

/**
 * Scroll behavior for jumps inside the app (outline, headings). Smooth by
 * default; instant when the user asked for less motion. The scroll itself still
 * happens: only the animation is dropped.
 */
export function scrollBehavior() {
  const asksLessMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return asksLessMotion ? 'auto' : 'smooth';
}
