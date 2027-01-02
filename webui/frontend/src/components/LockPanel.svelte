<script>
  import { panelSide, pop } from '../lib/motion.js';
  import NoteLock from './NoteLock.svelte';
  import { localizedText } from '../lib/strings.js';

  /** The open note's path, as the editor holds it. */
  export let filePath = '';
  export let locked = false;
  export let unlocked = false;
  export let e2ee = false;
  export let panelClass = '';
  /** The footer's focus-first-control action, passed in so every property panel focuses the same way. */
  export let focusAction;
</script>

<div in:pop={{ side: panelSide(panelClass) }} out:pop={{ side: panelSide(panelClass) }} use:focusAction role="dialog" aria-label={$localizedText.lock.title} data-testid="property-panel" data-panel="lock" class="{panelClass} sm:left-auto sm:right-0 sm:!w-80">
  <NoteLock {filePath} {locked} {unlocked} {e2ee} on:changed />
</div>
