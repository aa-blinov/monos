<script>
  /**
   * The empty Cloud board on first launch: three calm cards styled like Monos
   * note cards — start writing (blank or today), bring notes via ZIP import, or
   * add three example notes with wiki links and tasks — plus a quiet row of
   * keyboard hints below. No pop-up tour, no local-only actions.
   */
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { PenLine, Sparkles, Upload } from 'lucide-svelte';
  import { localizedText } from '../lib/strings.js';
  import { shortcutLabel } from '../lib/shortcut-label.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';

  export let mobile = false;
  export let terminal = false;
  export let seedingStarter = false;

  const dispatch = createEventDispatcher();

  const vault = getVaultRuntime();
  const can = (name) => vault.capabilities.includes(name);
  const caps = {
    search: can('search'),
    help: can('help'),
    create: can('notes.create'),
    settings: can('settings.sync') || can('export'),
  };

  const cardClass = 'flex min-w-0 flex-col rounded-ui border border-[var(--monos-card-border)] bg-[var(--monos-card-bg)] p-6 [box-shadow:var(--monos-card-shadow)]';
  const iconBadgeClass = 'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-secondary)] text-[var(--ui-accent-text)]';
  const kbd = 'rounded-ui border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[length:var(--text-whisper-lg)] text-[var(--text-primary)]';

  $: text = $localizedText.app.welcome;
  $: visibleCards = 1 + (caps.settings ? 1 : 0) + (caps.create ? 1 : 0);
  $: gridClass = visibleCards >= 3
    ? 'grid-cols-1 md:grid-cols-3'
    : visibleCards === 2
      ? 'grid-cols-1 md:grid-cols-2'
      : 'grid-cols-1';
</script>

<div class="mx-auto flex min-h-[60vh] max-w-5xl flex-col justify-center py-8 max-sm:min-h-0 max-sm:justify-start max-sm:py-4" data-testid="first-run-welcome">
  <h1 class="font-serif text-3xl tracking-tight text-[var(--text-primary)]">{text.title}</h1>
  <p class="mt-3 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">{text.cloudLead}</p>

  <div class="mt-8 grid gap-4 {gridClass}">
    <section class={cardClass} data-testid="welcome-write">
      <span class={iconBadgeClass} aria-hidden="true">
        <PenLine size="16" strokeWidth="1.7" />
      </span>
      <h2 class="mt-4 text-base font-bold text-[var(--text-primary)]">{text.writeTitle}</h2>
      <p class="mt-1.5 flex-1 text-sm leading-relaxed text-[var(--text-secondary)]">{text.cloudWriteText}</p>
      <div class="mt-6 flex flex-wrap justify-end gap-2 max-sm:flex-col-reverse max-sm:items-stretch">
        <Button variant="secondary" size="md" type="button" class="normal-case tracking-normal font-medium max-sm:min-h-11" data-testid="welcome-today-action" on:click={() => dispatch('todayNote')}>{text.todayAction}</Button>
        <Button variant="primary" size="md" type="button" class="monos-cta normal-case tracking-normal font-semibold max-sm:min-h-11" data-testid="welcome-write-action" on:click={() => dispatch('newNote')}>{text.writeAction}</Button>
      </div>
    </section>

    {#if caps.settings}
      <section class={cardClass} data-testid="welcome-import">
        <span class={iconBadgeClass} aria-hidden="true">
          <Upload size="16" strokeWidth="1.7" />
        </span>
        <h2 class="mt-4 text-base font-bold text-[var(--text-primary)]">{text.cloudImportTitle}</h2>
        <p class="mt-1.5 flex-1 text-sm leading-relaxed text-[var(--text-secondary)]">{text.cloudImportText}</p>
        <div class="mt-6 flex flex-wrap justify-end gap-2 max-sm:flex-col max-sm:items-stretch">
          <Button variant="secondary" size="md" type="button" class="normal-case tracking-normal font-medium max-sm:min-h-11" data-testid="welcome-import-action" on:click={() => dispatch('importNotes')}>{text.cloudImportAction}</Button>
        </div>
      </section>
    {/if}

    {#if caps.create}
      <section class={cardClass} data-testid="welcome-starter">
        <span class={iconBadgeClass} aria-hidden="true">
          <Sparkles size="16" strokeWidth="1.7" />
        </span>
        <h2 class="mt-4 text-base font-bold text-[var(--text-primary)]">{text.starterTitle}</h2>
        <p class="mt-1.5 flex-1 text-sm leading-relaxed text-[var(--text-secondary)]">{text.starterText}</p>
        <div class="mt-6 flex flex-wrap justify-end gap-2 max-sm:flex-col max-sm:items-stretch">
          <Button
            variant="secondary"
            size="md"
            type="button"
            class="normal-case tracking-normal font-medium max-sm:min-h-11"
            data-testid="welcome-starter-action"
            disabled={seedingStarter}
            loading={seedingStarter}
            on:click={() => dispatch('seedStarter')}
          >{text.starterAction}</Button>
        </div>
      </section>
    {/if}
  </div>

  <div class="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-[var(--text-secondary)] max-sm:mt-6" data-testid="first-run-tips">
    {#if !mobile && caps.search}<span><kbd class={kbd}>{shortcutLabel('Ctrl+K')}</kbd> {text.tipSearch}</span>{/if}
    <span><kbd class={kbd}>[[</kbd> {text.tipLinks}</span>
    <span><kbd class={kbd}>/</kbd> {text.tipBlocks}</span>
    {#if terminal}<span><kbd class={kbd}>{shortcutLabel('Ctrl+J')}</kbd> {text.tipAgent}</span>{/if}
    {#if caps.help}<Button variant="text" size="md" class="ml-auto normal-case tracking-normal" on:click={() => dispatch('openHelp')}>{text.help}</Button>{/if}
  </div>
</div>
