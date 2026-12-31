<script>
  import { createEventDispatcher } from 'svelte';
  import { FieldControl, IconButton } from '@monos/ui';
  import { Search, ChevronUp, ChevronDown, X } from 'lucide-svelte';
  import { SEARCH_BUTTON_COMPACT_CLASS, SEARCH_ICON_COMPACT_CLASS, SEARCH_INPUT_COMPACT_CLASS } from '../lib/search-field.js';
  import { localizedText } from '../lib/strings.js';

  /** The search term, two-way: typing re-reads it here and asks the editor to re-apply the search. */
  export let value = '';
  /** The match counter as formatted by the editor ("2 matches", "1 of 2"). */
  export let label = '';
  export let inputEl = null;

  const dispatch = createEventDispatcher();

  // Input wiring goes through the kit field's forwarded events, not an assigned oninput property:
  // the kit's own input listener flushes synchronously mid-dispatch, and a property handler then
  // reads a DOM value the flush has already overwritten from the (stale) bound value — typed text
  // vanished before the handler saw it. The forwarded event fires inside the kit listener, while
  // the just-typed value is still on the element. Enter steps, Escape closes — the editor owns the
  // search state itself and only hears the intent here.
  function onInput(event) {
    value = event.detail.target.value;
    dispatch('termchange', value);
  }
  function onKeydown(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      dispatch('step', { backwards: event.shiftKey });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dispatch('close');
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'g') {
      event.preventDefault();
      dispatch('step', { backwards: event.shiftKey });
    }
  }
</script>

<div role="presentation" class="flex flex-wrap items-center gap-2 border-b border-[var(--note-page-border,var(--border-subtle))] bg-[var(--note-page-panel,var(--bg-primary))] px-4 py-1.5 lg:py-2" data-testid="note-find" on:keydown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); dispatch('close'); } }}>
  <div class="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
    <Search size={14} strokeWidth="1.7" class={SEARCH_ICON_COMPACT_CLASS} aria-hidden="true" />
    <FieldControl
      bind:inputEl
      bind:value
      on:input={onInput}
      on:keydown={onKeydown}
      placeholder={$localizedText.richEditor.findPlaceholder}
      aria-label={$localizedText.richEditor.find}
      class="h-8 {SEARCH_INPUT_COMPACT_CLASS} pr-2"
      data-testid="note-find-input"
    />
  </div>
  <span class="shrink-0 text-xs tabular-nums text-[var(--text-tertiary)]" data-testid="note-find-count">{label}</span>
  <div class="ml-auto flex shrink-0 items-center gap-1">
    <IconButton bare tooltipText="" class={SEARCH_BUTTON_COMPACT_CLASS} label={$localizedText.richEditor.findPrevious} on:click={() => dispatch('step', { backwards: true })}><ChevronUp size={14} strokeWidth="1.7" aria-hidden="true" /></IconButton>
    <IconButton bare tooltipText="" class={SEARCH_BUTTON_COMPACT_CLASS} label={$localizedText.richEditor.findNext} on:click={() => dispatch('step', { backwards: false })}><ChevronDown size={14} strokeWidth="1.7" aria-hidden="true" /></IconButton>
    <IconButton bare tooltipText="" class={SEARCH_BUTTON_COMPACT_CLASS} label={$localizedText.richEditor.findClose} on:click={() => dispatch('close')}><X size={14} strokeWidth="1.7" aria-hidden="true" /></IconButton>
  </div>
</div>
