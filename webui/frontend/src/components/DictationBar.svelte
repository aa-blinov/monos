<script>
  import { AlertCircle, Check, ChevronDown, Download, Loader2, MicOff, RotateCcw, X } from 'lucide-svelte';
  import { Menu as DropdownMenu } from '@monos/ui';
  import { TINYASR_LANGUAGES, getAsrLangMeta } from '../lib/tinyasr-languages.js';
  import { shortcutLabel } from '../lib/shortcut-label.js';
  import { localizedText } from '../lib/strings.js';

  export let state = {
    status: 'idle',
    lang: 'auto',
    detectedLang: '',
    downloadingLang: '',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    audioLevel: 0,
    micSilent: false,
    recentLangs: [],
    committedText: '',
    partialText: '',
    fullText: '',
    errorCode: '',
  };
  export let layout = 'header'; // 'header' | 'bar'
  export let menuPlacement = 'bottom'; // 'bottom' | 'top'
  export let onStop = () => {};
  export let onCancel = () => {};
  export let onRetry = () => {};
  export let onChangeLang = () => {};

  let langMenuOpen = false;

  const coreEntries = TINYASR_LANGUAGES.filter((entry) => entry.core);
  const extendedEntries = TINYASR_LANGUAGES.filter((entry) => !entry.core);

  function shortCodeFor(code) {
    const meta = getAsrLangMeta(code);
    if (meta?.short) return meta.short;
    return String(code || '').toUpperCase();
  }

  $: isBar = layout === 'bar';
  $: active = Boolean(state && state.status !== 'idle');
  $: loadedMb = ((state.downloadedBytes || 0) / 1e6).toFixed(1);
  $: totalMb = ((state.totalBytes || 0) / 1e6).toFixed(1);
  $: loadedMbCompact = Math.round((state.downloadedBytes || 0) / 1e6);
  $: totalMbCompact = Math.round((state.totalBytes || 0) / 1e6);
  $: downloadLangShort = state.downloadingLang ? shortCodeFor(state.downloadingLang) : '';
  $: downloadStatus = $localizedText.dictation.downloading(state.progress || 0, loadedMb, totalMb);
  $: downloadShortLabel = $localizedText.dictation.downloadingShort(state.progress || 0, downloadLangShort);
  $: downloadSizeCompact = totalMbCompact > 0 ? $localizedText.dictation.downloadingSize(loadedMbCompact, totalMbCompact) : '';
  $: langItems = [
    { value: 'auto', label: $localizedText.dictation.langAuto, checked: state.lang === 'auto' },
    ...coreEntries.map((entry) => ({
      value: entry.code,
      label: entry.code === 'ru'
        ? $localizedText.dictation.langRu
        : entry.code === 'en'
          ? $localizedText.dictation.langEn
          : entry.code === 'uk'
            ? $localizedText.dictation.langUk
            : entry.label,
      checked: state.lang === entry.code,
    })),
    { separator: true },
    ...extendedEntries.map((entry) => ({
      value: entry.code,
      label: entry.label,
      checked: state.lang === entry.code,
    })),
  ];
  $: currentLangLabel = state.lang === 'auto'
    ? (state.detectedLang
      ? `${$localizedText.dictation.langAuto} (${shortCodeFor(state.detectedLang)})`
      : $localizedText.dictation.langAuto)
    : shortCodeFor(state.lang);
  $: compactLangLabel = state.lang === 'auto'
    ? (state.detectedLang
      ? shortCodeFor(state.detectedLang)
      : $localizedText.dictation.langAuto)
    : shortCodeFor(state.lang);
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
    if (state.errorCode === 'webview_mic') return dict.errorWebView;
    if (state.errorCode === 'mic_missing') return dict.errorMicMissing;
    if (state.errorCode === 'mic_busy') return dict.errorMicBusy;
    if (state.errorCode === 'unsupported') return dict.errorUnsupported;
    if (state.errorCode === 'offline') return dict.errorOffline;
    if (state.errorCode === 'model_load') return dict.errorModelLoad;
    return dict.errorGeneric;
  })();
  $: dotScale = 1 + Math.max(0, Math.min(1, state.audioLevel || 0)) * 0.45;
  $: langHint = `${$localizedText.dictation.langLabel} (${shortcutLabel('Alt+L')})`;
  $: doneHint = `${$localizedText.dictation.done} (${shortcutLabel('Alt+M')})`;
  $: cancelHint = `${$localizedText.dictation.cancel} (Esc)`;
  $: iconBtnSize = isBar ? 'h-9 w-9 max-sm:h-11 max-sm:w-11' : 'h-8 w-8';
  $: langBtnClass = isBar
    ? 'inline-flex h-9 max-sm:min-h-11 items-center gap-1 rounded-ui px-2 text-xs font-medium normal-case text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]'
    : 'inline-flex h-8 items-center gap-1 rounded-ui px-2 text-xs font-medium normal-case text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]';
  $: doneBtnClass = isBar
    ? 'inline-flex h-9 max-sm:min-h-11 shrink-0 items-center justify-center gap-1 rounded-ui bg-[var(--monos-cta)] px-3 text-xs font-medium normal-case text-[var(--monos-cta-ink)] outline-none transition hover:opacity-90 focus-visible:opacity-90'
    : 'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-ui bg-[var(--monos-cta)] px-2 text-xs font-medium normal-case text-[var(--monos-cta-ink)] outline-none transition hover:opacity-90 focus-visible:opacity-90 sm:px-2.5';

  function handleWindowKeydown(event) {
    if (!active || event.key !== 'Escape' || event.defaultPrevented || langMenuOpen) return;
    event.preventDefault();
    onCancel();
  }
</script>

<svelte:window on:keydown={handleWindowKeydown} />

{#if active}
  <div
    data-keep-page="true"
    class={isBar
      ? 'flex h-11 w-full min-w-0 items-center justify-between gap-2 px-1'
      : 'inline-flex h-8 shrink-0 items-center gap-1'}
    data-testid="dictation-bar"
    data-layout={layout}
    data-status={state.status}
    role="region"
    aria-label={$localizedText.dictation.start}
  >
    {#if state.status === 'downloading'}
      <div class={isBar ? 'flex min-w-0 flex-1 items-center gap-2' : 'inline-flex items-center gap-1'}>
        <span class="inline-flex min-w-0 items-center gap-1 text-xs text-[var(--text-secondary)]" role="status" title={downloadStatus} aria-label={downloadStatus}>
          <Download size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
          {#if isBar}
            <span class="truncate tabular-nums">{downloadShortLabel}</span>
            {#if downloadSizeCompact}
              <span class="shrink-0 tabular-nums text-[var(--text-tertiary)]">{downloadSizeCompact}</span>
            {/if}
          {:else}
            <span class="tabular-nums max-sm:hidden">{downloadShortLabel}</span>
            <span class="tabular-nums sm:hidden">{state.progress || 0}%</span>
          {/if}
        </span>
        <div
          class={isBar
            ? 'h-1.5 w-14 shrink-0 overflow-hidden rounded-ui bg-[var(--bg-secondary)]'
            : 'h-1.5 w-12 overflow-hidden rounded-ui bg-[var(--bg-secondary)] sm:w-16'}
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={state.progress || 0}
        >
          <div
            class="h-full rounded-ui bg-[var(--monos-cta)] transition-[width]"
            style={`width: ${Math.max(0, Math.min(100, state.progress || 0))}%`}
          ></div>
        </div>
      </div>
      <button
        type="button"
        data-testid="dictation-cancel"
        aria-label={$localizedText.dictation.cancel}
        title={cancelHint}
        on:mousedown|preventDefault
        on:click={onCancel}
        class="inline-flex {iconBtnSize} shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]"
      >
        <X size="14" strokeWidth="1.7" aria-hidden="true" />
      </button>
    {:else if state.status === 'loading' || state.status === 'finalizing'}
      <span class="{isBar ? 'flex min-w-0 flex-1 items-center gap-2' : 'inline-flex items-center gap-1'} text-xs text-[var(--text-secondary)]" role="status" title={statusText} aria-label={statusText}>
        <Loader2 size="14" strokeWidth="1.7" class="shrink-0 animate-spin text-[var(--text-secondary)]" aria-hidden="true" />
        <span class={isBar ? 'truncate' : 'max-sm:hidden'}>{state.status === 'loading' ? $localizedText.dictation.startingShort : $localizedText.dictation.finalizingShort}</span>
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
          class="inline-flex {iconBtnSize} shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]"
        >
          <X size="14" strokeWidth="1.7" aria-hidden="true" />
        </button>
      {/if}
    {:else if state.status === 'listening'}
      <span
        class={isBar ? 'flex min-w-0 flex-1 items-center gap-2 px-0.5' : 'inline-flex items-center gap-1 px-0.5'}
        role="status"
        title={state.micSilent ? $localizedText.dictation.micSilentHint : statusText}
        aria-label={state.micSilent ? $localizedText.dictation.micSilentHint : statusText}
      >
        {#if state.micSilent}
          <MicOff size="12" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
          <span class={isBar ? 'truncate text-xs text-[var(--text-tertiary)]' : 'text-xs text-[var(--text-tertiary)] max-md:hidden'}>{$localizedText.dictation.micSilent}</span>
        {:else}
          <span
            class="h-2 w-2 shrink-0 rounded-full bg-[var(--red)] transition-transform"
            style={`transform: scale(${dotScale.toFixed(2)})`}
            aria-hidden="true"
          ></span>
          {#if isBar}
            <span class="truncate text-xs font-medium text-[var(--text-primary)]">{$localizedText.dictation.listeningShort}</span>
          {:else}
            <span class="sr-only">{$localizedText.dictation.listeningShort}</span>
          {/if}
        {/if}
      </span>
      <div class={isBar ? 'flex shrink-0 items-center gap-1' : 'contents'}>
        <DropdownMenu
          bind:open={langMenuOpen}
          items={langItems}
          label={langHint}
          placement={menuPlacement}
          align="end"
          width="auto"
          class="!inline-flex items-center"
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
              class="{langBtnClass} {open ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
            >
              {#if isBar}
                <span>{currentLangLabel}</span>
              {:else}
                <span class="max-sm:hidden">{currentLangLabel}</span>
                <span class="sm:hidden">{compactLangLabel}</span>
              {/if}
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
          class="inline-flex {iconBtnSize} shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]"
        >
          <X size="14" strokeWidth="1.7" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="dictation-done"
          aria-label={$localizedText.dictation.done}
          title={doneHint}
          on:mousedown|preventDefault
          on:click={onStop}
          class={doneBtnClass}
        >
          <Check size="14" strokeWidth="1.7" aria-hidden="true" />
          <span class={isBar ? '' : 'max-sm:hidden'}>{$localizedText.dictation.done}</span>
        </button>
      </div>
    {:else if state.status === 'error'}
      <div class={isBar ? 'flex min-w-0 flex-1 items-center gap-2' : 'contents'}>
        <AlertCircle size="14" strokeWidth="1.7" class="shrink-0 text-[var(--red-text)]" aria-hidden="true" />
        <span class={isBar ? 'min-w-0 flex-1 truncate text-xs text-[var(--red-text)]' : 'max-w-[7rem] truncate text-xs text-[var(--red-text)] sm:max-w-[11rem]'} role="status" title={errorMessage}>{errorMessage}</span>
      </div>
      <div class={isBar ? 'flex shrink-0 items-center gap-1' : 'contents'}>
        <button
          type="button"
          data-testid="dictation-retry"
          aria-label={$localizedText.dictation.retry}
          title={$localizedText.dictation.retry}
          on:mousedown|preventDefault
          on:click={onRetry}
          class="inline-flex {iconBtnSize} shrink-0 items-center justify-center rounded-ui bg-[var(--monos-cta)] text-[var(--monos-cta-ink)] outline-none transition hover:opacity-90 focus-visible:opacity-90"
        >
          <RotateCcw size="14" strokeWidth="1.7" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="dictation-close"
          aria-label={$localizedText.dictation.close}
          title={$localizedText.dictation.close}
          on:mousedown|preventDefault
          on:click={onCancel}
          class="inline-flex {iconBtnSize} shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] outline-none transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] focus-visible:bg-[color-mix(in_srgb,var(--bg-secondary)_80%,transparent)] focus-visible:text-[var(--text-primary)]"
        >
          <X size="14" strokeWidth="1.7" aria-hidden="true" />
        </button>
      </div>
    {/if}
  </div>
{/if}

<style>
  :global([data-testid="dictation-lang-menu"]) {
    max-height: min(20rem, calc(var(--visual-viewport-height, 100dvh) - 5rem));
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
</style>
