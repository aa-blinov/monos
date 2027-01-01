<script>
  import { AlertCircle, Download, Loader2 } from 'lucide-svelte';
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

  const LANG_LABELS = {
    ru: 'RU',
    en: 'EN',
    uk: 'UK',
  };

  $: active = Boolean(state && state.status !== 'idle');
  $: loadedMb = ((state.downloadedBytes || 0) / 1e6).toFixed(1);
  $: totalMb = ((state.totalBytes || 0) / 1e6).toFixed(1);
  $: errorMessage = (() => {
    const dict = $localizedText.dictation;
    if (state.errorCode === 'mic_denied') return dict.errorMicDenied;
    if (state.errorCode === 'unsupported') return dict.errorUnsupported;
    if (state.errorCode === 'model_load') return dict.errorModelLoad;
    return dict.errorGeneric;
  })();

  function handleWindowKeydown(event) {
    if (!active || event.key !== 'Escape') return;
    event.preventDefault();
    onCancel();
  }
</script>

<svelte:window on:keydown={handleWindowKeydown} />

{#if active}
  <div
    class="shrink-0 border-b border-[var(--note-page-border,var(--monos-hairline))] bg-[var(--note-page-panel,var(--bg-primary))] px-4 py-2 lg:px-12"
    data-testid="dictation-bar"
    data-status={state.status}
    role="region"
    aria-label={$localizedText.dictation.start}
  >
    <div class="mx-auto flex max-w-[48rem] flex-col gap-2">
      <div class="flex flex-wrap items-center gap-2">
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
            {#if state.lang === 'auto' && state.detectedLang}
              <span class="shrink-0 rounded-ui bg-[var(--bg-secondary)] px-1.5 py-0.5 text-[length:var(--text-whisper)] font-medium text-[var(--text-secondary)]" data-testid="dictation-detected-lang">
                {LANG_LABELS[state.detectedLang] || state.detectedLang.toUpperCase()}
              </span>
            {/if}
          {:else if state.status === 'error'}
            <AlertCircle size="14" strokeWidth="1.7" class="shrink-0 text-[var(--red-text)]" aria-hidden="true" />
            <span class="truncate text-[var(--red-text)]">{errorMessage}</span>
          {/if}
        </div>

        <div class="ml-auto flex shrink-0 items-center gap-2">
          {#if state.status === 'downloading' || state.status === 'loading' || state.status === 'listening'}
            <select
              aria-label={$localizedText.dictation.langLabel}
              data-testid="dictation-lang-select"
              value={state.lang}
              on:change={(event) => onChangeLang(event.currentTarget.value)}
              class="select-chevron h-7 max-sm:h-9 w-auto appearance-none rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] pl-2.5 pr-6 text-xs text-[var(--text-primary)] outline-none transition hover:border-[var(--text-tertiary)]"
            >
              <option value="auto">{$localizedText.dictation.langAuto}</option>
              <option value="ru">RU</option>
              <option value="en">EN</option>
              <option value="uk">UK</option>
            </select>
          {/if}

          {#if state.status === 'listening'}
            <button
              type="button"
              data-testid="dictation-cancel"
              on:click={onCancel}
              class="inline-flex h-7 max-sm:h-9 items-center justify-center rounded-ui px-2.5 text-xs font-medium normal-case text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
            >{$localizedText.dictation.cancel}</button>
            <button
              type="button"
              data-testid="dictation-insert"
              on:click={onStop}
              class="inline-flex h-7 max-sm:h-9 items-center justify-center rounded-ui bg-[var(--monos-cta)] px-3 text-xs font-medium normal-case text-[var(--monos-cta-ink)] transition hover:opacity-90"
            >{$localizedText.dictation.insert}</button>
          {:else if state.status === 'downloading' || state.status === 'loading'}
            <button
              type="button"
              data-testid="dictation-cancel"
              on:click={onCancel}
              class="inline-flex h-7 max-sm:h-9 items-center justify-center rounded-ui px-2.5 text-xs font-medium normal-case text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
            >{$localizedText.dictation.cancel}</button>
          {:else if state.status === 'error'}
            <button
              type="button"
              data-testid="dictation-retry"
              on:click={onRetry}
              class="inline-flex h-7 max-sm:h-9 items-center justify-center rounded-ui bg-[var(--monos-cta)] px-3 text-xs font-medium normal-case text-[var(--monos-cta-ink)] transition hover:opacity-90"
            >{$localizedText.dictation.retry}</button>
            <button
              type="button"
              data-testid="dictation-close"
              on:click={onCancel}
              class="inline-flex h-7 max-sm:h-9 items-center justify-center rounded-ui px-2.5 text-xs font-medium normal-case text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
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
      {:else if state.status === 'listening' || state.status === 'finalizing'}
        <div
          class="max-h-16 overflow-y-auto rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-1.5 text-sm leading-relaxed"
          data-testid="dictation-preview"
        >
          {#if state.committedText || state.partialText}
            {#if state.committedText}<span class="text-[var(--text-primary)]">{state.committedText}</span>{/if}{#if state.committedText && state.partialText && !state.committedText.endsWith('\n')}{' '}{/if}{#if state.partialText}<span class="text-[var(--text-secondary)]">{state.partialText}</span>{/if}
          {:else}
            <span class="text-[var(--text-tertiary)]">{$localizedText.dictation.placeholder}</span>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/if}
