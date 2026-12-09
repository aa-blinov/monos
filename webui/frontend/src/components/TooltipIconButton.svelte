<script>
  import { onMount, tick } from 'svelte';
  import { IconButton as KitIconButton } from '@monos/ui';
  import { HOVER_DELAY, placeTooltip, tooltipClass } from '../lib/tooltip.js';

  export let label;
  export let tooltip = label;
  export let type = 'button';
  export let disabled = false;
  export let pressed = undefined;
  export let tooltipPosition = 'bottom';
  export let tooltipAlign = 'center';
  // A name beside the glyph, on a screen wide enough to carry it. A row of bare icons asks the person to
  // recognise eight shapes; the footer of a note has the room to say what they are, and the tooltip alone is
  // only found by whoever already suspects the icon does something.
  export let showLabel = false;
  // The name on screen, when the spoken one is a sentence: "Move to trash" is right for a screen reader and too
  // long for a strip of buttons.
  export let shortLabel = '';

  let className = '';
  export { className as class };

  // The node itself, for a parent that has to hand the focus back when its panel closes. The kit's IconButton does
  // not hand its node out (its `buttonEl` is not a prop), so it is read from the wrapper below.
  export let buttonEl = null;
  let hostEl;

  function findButton() {
    if (hostEl && !buttonEl) buttonEl = hostEl.querySelector('button');
  }

  onMount(findButton);
  $: if (hostEl) findButton();

  $: tooltipClassName = tooltipClass(tooltip);
  $: ariaPressed = $$restProps['aria-pressed'];
  $: isPressed = pressed ?? (ariaPressed === true || ariaPressed === 'true');

  let tooltipEl;
  let tooltipVisible = false;
  let tooltipStyle = '';

  function positionTooltip() {
    findButton();
    const anchor = buttonEl || hostEl;
    if (!anchor || !tooltipEl || typeof window === 'undefined') return;
    const { left, top } = placeTooltip(anchor.getBoundingClientRect(), tooltipEl.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, { position: tooltipPosition, align: tooltipAlign });
    tooltipStyle = `left: ${left}px; top: ${top}px;`;
  }

  // The pointer passing over a button on its way elsewhere should not set off a tooltip: it waits a moment.
  // Keyboard focus shows it at once — that is someone asking what the button is.
  let hoverTimer = null;

  async function reveal() {
    if (!tooltip) return;
    if (typeof window !== 'undefined' && window.innerWidth < 640) return;
    tooltipVisible = true;
    await tick();
    positionTooltip();
  }

  function showTooltip(event) {
    if (!tooltip) return;
    clearTimeout(hoverTimer);
    if (event?.type === 'focus' || event?.type === 'focusin') {
      void reveal();
      return;
    }
    hoverTimer = setTimeout(() => { void reveal(); }, HOVER_DELAY);
  }

  function hideTooltip() {
    clearTimeout(hoverTimer);
    tooltipVisible = false;
  }
</script>

<span
  bind:this={hostEl}
  class="inline-flex"
  role="presentation"
  on:mouseenter={showTooltip}
  on:mouseleave={hideTooltip}
  on:focusin={showTooltip}
  on:focusout={hideTooltip}
  on:click={hideTooltip}
  on:pointerdown
  on:mousedown
  on:dblclick
  on:contextmenu
>
  <KitIconButton
    bare
    {type}
    {disabled}
    pressed={isPressed}
    {label}
    tooltipText=""
    class="{className} inline-flex items-center justify-center {isPressed ? 'ui-selected' : ''} {showLabel ? 'lg:!w-auto lg:gap-1.5 lg:px-2' : ''}"
    {...$$restProps}
    on:click
    on:focus={showTooltip}
    on:blur={hideTooltip}
    on:keydown
  >
    <slot />
    {#if showLabel}<span class="hidden max-w-[12rem] truncate text-xs normal-case tracking-normal lg:inline">{shortLabel || label}</span>{/if}
  </KitIconButton>

  {#if tooltipVisible}
    <span
      bind:this={tooltipEl}
      role="tooltip"
      class={tooltipClassName}
      style={tooltipStyle}
    >
      {tooltip}
    </span>
  {/if}
</span>
