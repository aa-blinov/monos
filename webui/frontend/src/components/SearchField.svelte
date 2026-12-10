<script>
  /**
   * The app's search box: the kit's SearchField with Monos's event shape and
   * the app's `inputEl` binding. `trailing` is the product's own action inside
   * the field, such as Save search.
   */
  import { createEventDispatcher } from 'svelte';
  import { SearchField as KitSearchField } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  export let value = '';
  export let placeholder = '';
  export let label = placeholder;
  export let testid = undefined;
  export let id = undefined;
  export let inputEl = null;

  let className = '';
  export { className as class };

  const dispatch = createEventDispatcher();

  function onInput(event) {
    value = event.detail?.currentTarget?.value ?? value;
    dispatch('input', value);
  }

  function forwardKeydown(event) {
    dispatch('keydown', event.detail ?? event);
  }

  function forwardFocus(event) {
    dispatch('focus', event.detail ?? event);
  }

  function onClear() {
    value = '';
    dispatch('input', value);
    dispatch('clear');
    inputEl?.focus();
  }
</script>

<KitSearchField
  bind:value
  bind:inputEl
  {placeholder}
  {label}
  {id}
  data-testid={testid}
  clearLabel={$localizedText.header.closeSearch}
  class="{className} monos-search-field"
  on:input={onInput}
  on:clear={onClear}
  on:keydown={forwardKeydown}
  on:focus={forwardFocus}
  {...$$restProps}
>
  <svelte:fragment slot="trailing">
    {#if $$slots.trailing}<slot name="trailing" />{/if}
  </svelte:fragment>
</KitSearchField>

<style>
  /* The kit's clear button and any trailing action (save search) are 24px on every width: fine for a mouse,
     a miss for a thumb. Below sm the buttons inside the field hold the same 44px as every other phone target;
     the field itself is already h-11 there, so nothing grows. */
  @media (max-width: 639px) {
    /* Fully global on purpose: the buttons live in the kit's DOM, which this component's scope hash never reaches.
       In-field buttons (the kit's clear, a trailing action like save search) take the field's full mobile
       height, 44px — the area doubles at no layout cost. Their width stays the kit's 24px: in the phone header
       the field is only ~170px wide, and widening both buttons to 44px left the typed text 26px and clipped
       («release» showed as «e», measured) — a worse trade than the width, which already clears WCAG 2.5.8's
       24px minimum. Height is where the miss was: 24px in a 44px field. */
    :global(.monos-search-field button) {
      min-height: 2.75rem;
    }
  }
</style>
