<script>
  /**
   * The empty board on first launch: three ways in, side by side — start writing, bring the notes you already
   * have, or sync with your other devices — and one quiet line of what to try next. No tour, no steps to click
   * through: each path is one button to where that work happens. A phone opening this computer's notes over
   * Wi-Fi gets only "start writing": the folder and GitHub belong to the computer.
   */
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { PenLine } from 'lucide-svelte';
  import { localizedText } from '../lib/strings.js';
  import { shortcutLabel } from '../lib/shortcut-label.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';

  export let mobile = false;
  export let terminal = false;

  const dispatch = createEventDispatcher();

  // The runtime is installed before the app mounts and changes only across a
  // full document reload. The folder/import/sync paths are Local-product
  // surfaces: a Cloud empty board offers only writing, never a Local fallback.
  const vault = getVaultRuntime();
  const can = (name) => vault.capabilities.includes(name);
  const caps = { search: can('search'), help: can('help') };

  const primaryAction = 'monos-cta';
  const kbd = 'rounded-ui border border-[var(--border-subtle)] px-1.5 py-0.5 text-[length:var(--text-whisper-lg)] text-[var(--text-primary)]';

  $: text = $localizedText.app.welcome;
  $: leadText = text.cloudLead;
  $: writeText = text.cloudWriteText;
</script>

<div class="mx-auto flex min-h-[60vh] max-w-5xl flex-col justify-center py-8 max-sm:min-h-[calc(100dvh-6rem)] max-sm:justify-start max-sm:py-4" data-testid="first-run-welcome">
  <h1 class="font-serif text-3xl tracking-tight text-[var(--text-primary)]">{text.title}</h1>
  <p class="mt-3 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">{leadText}</p>

  <div class="mt-8 grid gap-4 max-sm:flex max-sm:flex-1 max-sm:flex-col max-sm:justify-end">
    <section class="flex flex-col rounded-ui border border-[var(--text-secondary)] p-4" data-testid="welcome-write">
      <PenLine size="20" strokeWidth="1.7" class="text-[var(--text-secondary)]" aria-hidden="true" />
      <h2 class="mt-4 text-lg font-bold text-[var(--text-primary)]">{text.writeTitle}</h2>
      <p class="mt-1.5 flex-1 text-sm leading-relaxed text-[var(--text-secondary)]">{writeText}</p>
      <div class="mt-4 flex flex-wrap justify-end gap-x-6 gap-y-2">
        <Button variant="primary" size="lg" type="button" class="{primaryAction} max-sm:w-full" data-testid="welcome-write-action" on:click={() => dispatch('newNote')}>{text.writeAction}</Button>
      </div>
    </section>
  </div>

  <div class="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-[var(--text-secondary)] max-sm:mt-4" data-testid="first-run-tips">
    {#if !mobile && caps.search}<span><kbd class={kbd}>{shortcutLabel('Ctrl+K')}</kbd> {text.tipSearch}</span>{/if}
    <span><kbd class={kbd}>[[</kbd> {text.tipLinks}</span>
    <span><kbd class={kbd}>/</kbd> {text.tipBlocks}</span>
    {#if terminal}<span><kbd class={kbd}>{shortcutLabel('Ctrl+J')}</kbd> {text.tipAgent}</span>{/if}
    {#if caps.help}<Button variant="text" size="md" class="ml-auto" on:click={() => dispatch('openHelp')}>{text.help}</Button>{/if}
  </div>
</div>
