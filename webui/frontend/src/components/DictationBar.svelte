<script>
  import { AlertCircle, Check, ChevronDown, Download, Loader2, RotateCcw, X } from 'lucide-svelte';
  import { Menu as DropdownMenu } from '@monos/ui';
  import { shortcutLabel } from '../lib/shortcut-label.js';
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
  $: downloadStatus = $localizedText.dictation.downloading(state.progress || 0, loadedMb, totalMb);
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
  $: compactLangLabel = state.lang === 'auto'
    ? (state.detectedLang
      ? (LANG_SHORT[state.detectedLang] || state.detectedLang.toUpperCase())
      : $localizedText.dictation.langAuto)
    : (LANG_SHORT[state.lang] || String(state.lang || '').toUpperCase());
  $: statusText = state.status === 'loading'
    ? $localizedText.dictation.loading
    : state.status === 'finalizing'
      ? $localizedText.dictation.finalizing
      : state.status === 'listening'
        ? $localizedText.dictation.listening
        : downloadStatus;
  $: errorMessage = (() => {
    const dict = $localizedText.dictation;
    if (state.errorCode === 'mic_denied') return dict.errorMicDenied;
    if (state.errorCode === 'unsupported') return dict.errorUnsupported;
    if (state.errorCode === 'model_load') return dict.errorModelLoad;
    return dict.errorGeneric;
  })();
  $: langHint = `${$localizedText.dictation.langLabel} (${shortcutLabel('Alt+L')})`;
  $: doneHint = `${$localizedText.dictation.done} (${shortcutLabel('Alt+M')})`;
  $: cancelHint = `${$localizedText.dictation.cancel} (Esc)`;

  function handleWindowKeydown(event) {
    if (!active || event.key !== 'Escape' || event.defaultPrevented || langMenuOpen) return;
    event.preventDefault();
    onCancel();
  }
</script>

<svelte:window on:keydown={handleWindowKeydown} />

{#if active}
  <div
    class="inline-flex h-8 shrink-0 items-center gap-1"
    data-testid="dictation-bar"
    data-status={state.status}
    role="region"
    aria-label={$localizedText.dictation.start}
  >
    {#if state.status === 'downloading'}
      <span class="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)]" role="status" title={downloadStatus} aria-label={downloadStatus}>
        <Download size="12" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
        <span class="tabular-nums">{state.progress || 0}%</span>
      </span>
      <div
        class="hidden h-1.5 w-10 overflow-hidden rounded-ui bg-[var(--bg-secondary)] sm:block"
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
      <button
        type="button"
        data-testid="dictation-cancel"
        aria-label={$localizedText.dictation.cancel}
        title={cancelHint}
        on:mousedown|preventDefault
        on:click={onCancel}
        class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]"
      >
        <X size="12" strokeWidth="1.7" aria-hidden="true" />
      </button>
    {:else if state.status === 'loading' || state.status === 'finalizing'}
      <span class="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)]" role="status" title={statusText} aria-label={statusText}>
        <Loader2 size="12" strokeWidth="1.7" class="shrink-0 animate-spin text-[var(--text-tertiary)]" aria-hidden="true" />
        <span class="sr-only">{statusText}</span>
      </span>
      {#if state.status === 'loading'}
        <button
          type="button"
          data-testid="dictation-cancel"
          aria-label={$localizedText.dictation.cancel}
          title={cancelHint}
          on:mousedown|preventDefault
          on:click={onCancel}
          class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]"
        >
          <X size="12" strokeWidth="1.7" aria-hidden="true" />
        </button>
      {/if}
    {:else if state.status === 'listening'}
      <span class="inline-flex items-center px-0.5" role="status" title={statusText} aria-label={statusText}>
        <span class="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--red)]" aria-hidden="true"></span>
        <span class="sr-only">{$localizedText.dictation.listeningShort}</span>
      </span>
      <DropdownMenu
        bind:open={langMenuOpen}
        items={langItems}
        label={langHint}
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
            title={langHint}
            on:mousedown|preventDefault
            on:click={toggle}
            class="inline-flex h-7 items-center gap-1 rounded-ui px-1.5 text-xs font-medium normal-case text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)] {open ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
          >
            <span class="max-sm:hidden">{currentLangLabel}</span>
            <span class="sm:hidden">{compactLangLabel}</span>
            <ChevronDown size="12" strokeWidth="1.7" class="shrink-0 opacity-70" aria-hidden="true" />
          </button>
        </svelte:fragment>
      </DropdownMenu>
      <button
        type="button"
        data-testid="dictation-cancel"
        aria-label={$localizedText.dictation.cancel}
        title={cancelHint}
        on:mousedown|preventDefault
        on:click={onCancel}
        class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]"
      >
        <X size="12" strokeWidth="1.7" aria-hidden="true" />
      </button>
      <button
        type="button"
        data-testid="dictation-done"
        aria-label={$localizedText.dictation.done}
        title={doneHint}
        on:mousedown|preventDefault
        on:click={onStop}
        class="inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-ui bg-[var(--monos-cta)] px-1.5 text-xs font-medium normal-case text-[var(--monos-cta-ink)] outline-none transition hover:opacity-90 focus-visible:opacity-90 sm:px-2"
      >
        <Check size="12" strokeWidth="1.7" aria-hidden="true" />
        <span class="max-sm:hidden">{$localizedText.dictation.done}</span>
      </button>
    {:else if state.status === 'error'}
      <AlertCircle size="12" strokeWidth="1.7" class="shrink-0 text-[var(--red-text)]" aria-hidden="true" />
      <span class="max-w-[7rem] truncate text-xs text-[var(--red-text)] sm:max-w-[11rem]" role="status" title={errorMessage}>{errorMessage}</span>
      <button
        type="button"
        data-testid="dictation-retry"
        aria-label={$localizedText.dictation.retry}
        title={$localizedText.dictation.retry}
        on:mousedown|preventDefault
        on:click={onRetry}
        class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui bg-[var(--monos-cta)] text-[var(--monos-cta-ink)] outline-none transition hover:opacity-90 focus-visible:opacity-90"
      >
        <RotateCcw size="12" strokeWidth="1.7" aria-hidden="true" />
      </button>
      <button
        type="button"
        data-testid="dictation-close"
        aria-label={$localizedText.dictation.close}
        title={$localizedText.dictation.close}
        on:mousedown|preventDefault
        on:click={onCancel}
        class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]"
      >
        <X size="12" strokeWidth="1.7" aria-hidden="true" />
      </button>
    {/if}
  </div>
{/if}
