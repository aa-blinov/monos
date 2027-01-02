<script>
  import { collapse } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl, IconButton } from '@monos/ui';
  import { Search, ChevronUp, ChevronDown, ChevronRight, X } from 'lucide-svelte';
  import { SEARCH_BUTTON_COMPACT_CLASS, SEARCH_ICON_COMPACT_CLASS, SEARCH_INPUT_COMPACT_CLASS } from '../lib/search-field.js';
  import { matchesCodeOrKey } from '../lib/keyboard-shortcuts.js';
  import { locale, localizedText } from '../lib/strings.js';

  /** The search term, two-way: typing re-reads it here and asks the editor to re-apply the search. */
  export let value = '';
  /** The replacement text when Replace row is open. */
  export let replaceValue = '';
  /** Whether Replace controls are allowed (false in read-only mode). */
  export let editable = false;
  export let replaceOpen = false;
  export let caseSensitive = false;
  /** The match counter as formatted by the editor ("2 matches", "1 of 2"). */
  export let label = '';
  export let inputEl = null;

  const dispatch = createEventDispatcher();
  $: isRu = $locale === 'ru';

  function onInput(event) {
    value = event.detail.target.value;
    dispatch('termchange', value);
  }
  function onReplaceInput(event) {
    replaceValue = event.detail.target.value;
    dispatch('replacechange', replaceValue);
  }
  function onKeydown(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      dispatch('step', { backwards: event.shiftKey });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dispatch('close');
    } else if ((event.metaKey || event.ctrlKey) && matchesCodeOrKey(event, 'KeyG', 'g')) {
      event.preventDefault();
      dispatch('step', { backwards: event.shiftKey });
    }
  }
</script>

<div in:collapse out:collapse role="presentation" class="flex flex-col gap-1.5 border-b border-[var(--note-page-border,var(--border-subtle))] bg-[var(--note-page-panel,var(--bg-primary))] px-4 py-1.5 lg:py-2" data-testid="note-find" on:keydown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); dispatch('close'); } }}>
  <div class="flex flex-wrap items-center gap-2">
    {#if editable}
      <IconButton
        bare
        data-testid="note-find-toggle-replace"
        label={isRu ? 'Показать замену' : 'Toggle replace'}
        class="{SEARCH_BUTTON_COMPACT_CLASS} shrink-0"
        on:click={() => dispatch('togglereplace')}
      >
        <ChevronRight size={14} strokeWidth="1.7" class="transition-transform {replaceOpen ? 'rotate-90' : ''}" aria-hidden="true" />
      </IconButton>
    {/if}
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
    <button
      type="button"
      data-testid="note-find-case"
      aria-pressed={caseSensitive}
      title={isRu ? 'Учитывать регистр' : 'Match case'}
      class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui border text-xs font-semibold transition {caseSensitive ? 'border-[var(--text-primary)] bg-[var(--bg-secondary)] text-[var(--text-primary)]' : 'border-transparent text-[var(--text-tertiary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'}"
      on:click={() => dispatch('togglecase')}
    >Aa</button>
    <span class="shrink-0 text-xs tabular-nums text-[var(--text-tertiary)]" data-testid="note-find-count">{label}</span>
    <div class="ml-auto flex shrink-0 items-center gap-1">
      <IconButton bare class={SEARCH_BUTTON_COMPACT_CLASS} label={$localizedText.richEditor.findPrevious} on:click={() => dispatch('step', { backwards: true })}><ChevronUp size={14} strokeWidth="1.7" aria-hidden="true" /></IconButton>
      <IconButton bare class={SEARCH_BUTTON_COMPACT_CLASS} label={$localizedText.richEditor.findNext} on:click={() => dispatch('step', { backwards: false })}><ChevronDown size={14} strokeWidth="1.7" aria-hidden="true" /></IconButton>
      <IconButton bare class={SEARCH_BUTTON_COMPACT_CLASS} label={$localizedText.richEditor.findClose} on:click={() => dispatch('close')}><X size={14} strokeWidth="1.7" aria-hidden="true" /></IconButton>
    </div>
  </div>
  {#if editable && replaceOpen}
    <div class="flex flex-wrap items-center gap-2 pl-0 sm:pl-8" data-testid="note-replace-row">
      <div class="min-w-0 flex-1 sm:w-64 sm:flex-none">
        <FieldControl
          bind:value={replaceValue}
          on:input={onReplaceInput}
          on:keydown={(event) => { if (event.key === 'Enter') { event.preventDefault(); dispatch('replace'); } else if (event.key === 'Escape') { event.preventDefault(); dispatch('close'); } }}
          placeholder={isRu ? 'Заменить на…' : 'Replace with…'}
          aria-label={isRu ? 'Заменить на' : 'Replace with'}
          class="h-8 w-full rounded-ui border border-[var(--border-subtle)] bg-transparent px-2.5 text-xs text-[var(--text-primary)] outline-none"
          data-testid="note-replace-input"
        />
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <Button variant="secondary" size="sm" type="button" data-testid="note-replace-one" disabled={!value} class="h-7 px-2.5 text-xs normal-case tracking-normal" on:click={() => dispatch('replace')}>
          {isRu ? 'Заменить' : 'Replace'}
        </Button>
        <Button variant="quiet" size="sm" type="button" data-testid="note-replace-all" disabled={!value} class="h-7 px-2.5 text-xs normal-case tracking-normal" on:click={() => dispatch('replaceall')}>
          {isRu ? 'Все' : 'All'}
        </Button>
      </div>
    </div>
  {/if}
</div>
