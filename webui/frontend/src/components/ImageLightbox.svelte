<script>
  import { fade } from '../lib/motion.js';
  import { createEventDispatcher, onMount } from 'svelte';
  import { ChevronLeft, ChevronRight, Download, Minus, Plus, X } from 'lucide-svelte';
  import { IconButton } from '@monos/ui';
  import { locale } from '../lib/strings.js';

  export let images = []; // [{ src, alt, caption }]
  export let index = 0;

  const dispatch = createEventDispatcher();
  let zoom = 1;
  let rootEl;

  $: safeIndex = images.length > 0 ? ((index % images.length) + images.length) % images.length : 0;
  $: current = images[safeIndex] || null;
  $: isRu = $locale === 'ru';

  function close() {
    dispatch('close');
  }

  function step(delta) {
    if (images.length <= 1) return;
    index = ((safeIndex + delta) % images.length + images.length) % images.length;
    zoom = 1;
  }

  function setZoom(next) {
    zoom = Math.max(1, Math.min(4, Math.round(next * 100) / 100));
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      step(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      step(1);
    } else if (event.key === '+' || event.key === '=') {
      setZoom(zoom + 0.5);
    } else if (event.key === '-') {
      setZoom(zoom - 0.5);
    }
  }

  function onWheel(event) {
    if (!event.ctrlKey && !event.metaKey && zoom > 1) return;
    if (!event.ctrlKey && !event.metaKey && Math.abs(event.deltaY) < 4) return;
    event.preventDefault();
    if (event.deltaY < 0) setZoom(zoom + 0.25);
    else setZoom(zoom - 0.25);
  }

  onMount(() => {
    rootEl?.focus?.();
  });
</script>

<svelte:window on:keydown={onKeydown} />

{#if current}
  <div
    in:fade|global out:fade|global
    bind:this={rootEl}
    tabindex="-1"
    role="dialog"
    aria-modal="true"
    aria-label={current.caption || current.alt || (isRu ? 'Просмотр изображения' : 'Image viewer')}
    data-testid="image-lightbox"
    class="fixed inset-0 z-50 flex flex-col bg-[color-mix(in_srgb,var(--bg-primary)_96%,transparent)] text-[var(--text-primary)] backdrop-blur-sm outline-none"
    on:click|self={close}
    on:wheel={onWheel}
  >
    <div class="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3">
      <div class="min-w-0 truncate text-xs text-[var(--text-secondary)]">
        {#if images.length > 1}
          <span class="mr-2 tabular-nums">{safeIndex + 1}/{images.length}</span>
        {/if}
        <span>{current.caption || current.alt || ''}</span>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <IconButton bare tooltipText="" label={isRu ? 'Уменьшить' : 'Zoom out'} class="h-9 w-9 max-sm:h-11 max-sm:w-11 rounded-ui text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]" on:click={() => setZoom(zoom - 0.5)}>
          <Minus size="16" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
        <button type="button" class="h-9 max-sm:h-11 rounded-ui px-2 text-xs tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]" on:click={() => setZoom(zoom > 1 ? 1 : 2)}>
          {Math.round(zoom * 100)}%
        </button>
        <IconButton bare tooltipText="" label={isRu ? 'Увеличить' : 'Zoom in'} class="h-9 w-9 max-sm:h-11 max-sm:w-11 rounded-ui text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]" on:click={() => setZoom(zoom + 0.5)}>
          <Plus size="16" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
        <a
          href={current.downloadSrc || current.src}
          download={current.downloadName || current.alt || 'image'}
          aria-label={isRu ? 'Скачать' : 'Download'}
          class="inline-flex h-9 w-9 max-sm:h-11 max-sm:w-11 items-center justify-center rounded-ui text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
        >
          <Download size="16" strokeWidth="1.7" aria-hidden="true" />
        </a>
        <IconButton bare tooltipText="" data-testid="lightbox-close" label={isRu ? 'Закрыть' : 'Close'} class="h-9 w-9 max-sm:h-11 max-sm:w-11 rounded-ui text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]" on:click={close}>
          <X size="20" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
      </div>
    </div>

    <div class="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-4" role="presentation" on:click|self={close}>
      {#if images.length > 1}
        <IconButton
          bare
          tooltipText=""
          data-testid="lightbox-prev"
          label={isRu ? 'Предыдущее изображение' : 'Previous image'}
          class="fixed left-3 top-1/2 z-10 h-11 w-11 -translate-y-1/2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
          on:click={() => step(-1)}
        >
          <ChevronLeft size="24" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
        <IconButton
          bare
          tooltipText=""
          data-testid="lightbox-next"
          label={isRu ? 'Следующее изображение' : 'Next image'}
          class="fixed right-3 top-1/2 z-10 h-11 w-11 -translate-y-1/2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
          on:click={() => step(1)}
        >
          <ChevronRight size="24" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
      {/if}
      <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
      <img
        src={current.src}
        alt={current.alt || ''}
        style="transform: scale({zoom}); transform-origin: center;"
        class="max-h-full max-w-full select-none object-contain transition-transform {zoom > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in'}"
        on:click={() => setZoom(zoom > 1 ? 1 : 2)}
      />
    </div>
  </div>
{/if}
