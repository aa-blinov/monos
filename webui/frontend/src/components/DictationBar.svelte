<script>
  import { AlertCircle, ChevronDown, Download, Loader2 } from 'lucide-svelte';
  import { Menu as DropdownMenu } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  export let state = {
    status: 'idle',
    lang: 'auto',
    detectedLang: '',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    committedText: '',
    partialText: '',
    fullText: '',
    errorCode: '',
  };
  export let onStop = () => {};
  export let onCancel = () => {};
  export let onRetry = () => {};
  export let onChangeLang = () => {};

  const LANG_SHORT = {
    ru: 'RU',
    en: 'EN',
    uk: 'UK',
  };

  let langMenuOpen = false;

  $: active = Boolean(state && state.status !== 'idle');
  $: loadedMb = ((state.downloadedBytes || 0) / 1e6).toFixed(1);
  $: totalMb = ((state.totalBytes || 0) / 1e6).toFixed(1);
  $: langItems = [
    { value: 'auto', label: $localizedText.dictation.langAuto, checked: state.lang === 'auto' },
    { value: 'ru', label: $localizedText.dictation.langRu, checked: state.lang === 'ru' },
    { value: 'en', label: $localizedText.dictation.langEn, checked: state.lang === 'en' },
    { value: 'uk', label: $localizedText.dictation.langUk, checked: state.lang === 'uk' },
  ];
  $: currentLangLabel = state.lang === 'auto'
    ? (state.detectedLang
      ? `${$localizedText.dictation.langAuto} (${LANG_SHORT[state.detectedLang] || state.detectedLang.toUpperCase()})`
      : $localizedText.dictation.langAuto)
    : (LANG_SHORT[state.lang] || String(state.lang || '').toUpperCase());
  $: errorMessage = (() => {
    const dict = $localizedText.dictation;
    if (state.errorCode === 'mic_denied') return dict.errorMicDenied;
    if (state.errorCode === 'unsupported') return dict.errorUnsupported;
    if (state.errorCode === 'model_load') return dict.errorModelLoad;
    return dict.errorGeneric;
  })();

  function handleWindowKeydown(event) {
    if (!active || event.key !== 'Escape' || event.defaultPrevented || langMenuOpen) return;
    event.preventDefault();
    onCancel();
  }
</script>

<svelte:window on:keydown={handleWindowKeydown} />

{#if active}
  <div
    class="relative z-30 shrink-0 border-b border-[var(--note-page-border,var(--monos-hairline))] bg-[var(--note-page-panel,var(--bg-primary))] px-4 py-1.5 lg:px-12"
    data-testid="dictation-bar"
    data-status={state.status}
    role="region"
    aria-label={$localizedText.dictation.start}
  >
    <div class="mx-auto flex max-w-[48rem] flex-col gap-1.5">
      <div class="flex items-center gap-2">
        <div class="flex min-w-0 flex-1 items-center gap-2 text-xs text-[var(--text-secondary)]" role="status">
          {#if state.status === 'downloading'}
            <Download size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
            <span class="truncate tabular-nums">
              {$localizedText.dictation.downloading(state.progress || 0, loadedMb, totalMb)}
            </span>
          {:else if state.status === 'loading'}
            <Loader2 size="14" strokeWidth="1.7" class="shrink-0 animate-spin text-[var(--text-tertiary)]" aria-hidden="true" />
            <span class="truncate">{$localizedText.dictation.loading}</span>
          {:else if state.status === 'finalizing'}
            <Loader2 size="14" strokeWidth="1.7" class="shrink-0 animate-spin text-[var(--text-tertiary)]" aria-hidden="true" />
            <span class="truncate">{$localizedText.dictation.finalizing}</span>
          {:else if state.status === 'listening'}
            <span class="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--red)]" aria-hidden="true"></span>
            <span class="truncate text-[var(--text-primary)] sm:hidden">{$localizedText.dictation.listeningShort}</span>
            <span class="truncate text-[var(--text-primary)] max-sm:hidden">{$localizedText.dictation.listening}</span>
          {:else if state.status === 'error'}
            <AlertCircle size="14" strokeWidth="1.7" class="shrink-0 text-[var(--red-text)]" aria-hidden="true" />
            <span class="truncate text-[var(--red-text)]">{errorMessage}</span>
          {/if}
        </div>

        <div class="ml-auto flex shrink-0 items-center gap-1.5">
          {#if state.status === 'downloading' || state.status === 'loading' || state.status === 'listening'}
            <DropdownMenu
              bind:open={langMenuOpen}
              items={langItems}
              label={$localizedText.dictation.langLabel}
              placement="bottom"
              align="end"
              width="auto"
              menuTestid="dictation-lang-menu"
              on:select={(event) => onChangeLang(event.detail.value)}
            >
              <svelte:fragment slot="trigger" let:open let:toggle let:triggerProps>
                <button
                  {...triggerProps}
                  type="button"
                  data-testid="dictation-lang-button"
                  on:mousedown|preventDefault
                  on:click={toggle}
                  class="inline-flex h-7 max-sm:h-8 items-center gap-1 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs font-medium normal-case text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] {open ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : ''}"
                >
                  <span>{currentLangLabel}</span>
                  <ChevronDown size="12" strokeWidth="1.7" class="shrink-0 opacity-70" aria-hidden="true" />
                </button>
              </svelte:fragment>
            </DropdownMenu>
          {/if}

          {#if state.status === 'listening'}
            <button
              type="button"
              data-testid="dictation-cancel"
              on:mousedown|preventDefault
              on:click={onCancel}
              class="inline-flex h-7 max-sm:h-8 items-center justify-center rounded-ui px-2.5 text-xs font-medium normal-case text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
            >{$localizedText.dictation.cancel}</button>
            <button
              type="button"
              data-testid="dictation-done"
              on:mousedown|preventDefault
              on:click={onStop}
              class="inline-flex h-7 max-sm:h-8 items-center justify-center rounded-ui bg-[var(--monos-cta)] px-3 text-xs font-medium normal-case text-[var(--monos-cta-ink)] transition hover:opacity-90"
            >{$localizedText.dictation.done}</button>
          {:else if state.status === 'downloading' || state.status === 'loading'}
            <button
              type="button"
              data-testid="dictation-cancel"
              on:mousedown|preventDefault
              on:click={onCancel}
              class="inline-flex h-7 max-sm:h-8 items-center justify-center rounded-ui px-2.5 text-xs font-medium normal-case text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
            >{$localizedText.dictation.cancel}</button>
          {:else if state.status === 'error'}
            <button
              type="button"
              data-testid="dictation-retry"
              on:mousedown|preventDefault
              on:click={onRetry}
              class="inline-flex h-7 max-sm:h-8 items-center justify-center rounded-ui bg-[var(--monos-cta)] px-3 text-xs font-medium normal-case text-[var(--monos-cta-ink)] transition hover:opacity-90"
            >{$localizedText.dictation.retry}</button>
            <button
              type="button"
              data-testid="dictation-close"
              on:mousedown|preventDefault
              on:click={onCancel}
              class="inline-flex h-7 max-sm:h-8 items-center justify-center rounded-ui px-2.5 text-xs font-medium normal-case text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
            >{$localizedText.dictation.close}</button>
          {/if}
        </div>
      </div>

      {#if state.status === 'downloading'}
        <div
          class="h-1.5 w-full overflow-hidden rounded-ui bg-[var(--bg-secondary)]"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={state.progress || 0}
        >
          <div
            class="h-full rounded-ui bg-[var(--monos-cta)] transition-[width] duration-150"
            style={`width: ${Math.max(0, Math.min(100, state.progress || 0))}%`}
          ></div>
        </div>
      {/if}
    </div>
  </div>
{/if}
