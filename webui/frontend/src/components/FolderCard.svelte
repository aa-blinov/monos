<script>
  import { createEventDispatcher } from 'svelte';
  import { ChevronRight, Folder } from 'lucide-svelte';
  import { Card as KitCard } from '@monos/ui';
  import { isEmojiIcon } from '../lib/icons.js';
  import { pickerIconMap } from '../lib/tree-icons.js';
  import { TREE_NOTE_PATHS_DRAG_TYPE } from '../lib/drag-payload.js';
  import { localizedText } from '../lib/strings.js';
  import { longPress } from '../lib/mobile-gestures.js';

  export let folder;
  export let compact = false;
  export let acceptDrop = false;

  const dispatch = createEventDispatcher();
  let dragOver = false;

  function parseDroppedPaths(dataTransfer) {
    if (!dataTransfer) return [];
    const raw = dataTransfer.getData(TREE_NOTE_PATHS_DRAG_TYPE);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.filter((p) => typeof p === 'string' && p.trim());
      } catch {
        // ignore malformed payload
      }
    }
    const plain = dataTransfer.getData('text/plain');
    return plain && plain.startsWith('notes/') ? [plain.trim()] : [];
  }

  function handleContextMenu(event) {
    event.preventDefault();
    const byKeyboard = event.buttons === 0 && !event.ctrlKey;
    const opener = event.currentTarget;
    const rect = byKeyboard ? opener?.getBoundingClientRect?.() : null;
    dispatch('context', {
      folder,
      x: rect ? rect.left + Math.min(32, rect.width / 2) : event.clientX,
      y: rect ? rect.top + Math.min(32, rect.height / 2) : event.clientY,
      byKeyboard,
      opener,
    });
  }

  function handleLongPress({ x, y, target }) {
    dispatch('context', { folder, x, y, byKeyboard: false, opener: target });
  }

  function handleDragOver(event) {
    if (!acceptDrop) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    dragOver = true;
  }

  function handleDragLeave() {
    dragOver = false;
  }

  function handleDrop(event) {
    if (!acceptDrop) return;
    event.preventDefault();
    dragOver = false;
    const paths = parseDroppedPaths(event.dataTransfer);
    if (paths.length > 0) dispatch('dropNotes', { folder, paths });
  }

  $: hasCustomColor = Boolean(folder?.color);
  $: accent = folder?.color || 'var(--ui-accent)';
  $: iconKey = typeof folder?.icon === 'string' ? folder.icon : '';
  $: emoji = isEmojiIcon(iconKey) ? iconKey : '';
  $: namedIcon = !emoji && iconKey && pickerIconMap[iconKey] ? pickerIconMap[iconKey] : Folder;
  $: previewText = Array.isArray(folder?.previewItems) ? folder.previewItems.filter(Boolean).join(', ') : '';
  $: cardStyle = hasCustomColor
    ? `--folder-accent: ${accent}; --folder-tint: color-mix(in srgb, ${accent} 12%, transparent); --folder-glow: color-mix(in srgb, ${accent} 18%, transparent);`
    : `--folder-accent: ${accent};`;
  $: cardClass = compact
    ? 'folder-card group relative flex h-48 w-full flex-col overflow-hidden rounded-ui border border-[var(--monos-card-border)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,var(--monos-card-bg))] px-3 py-3 text-left [box-shadow:var(--monos-card-shadow)] transition active:scale-[0.98] motion-reduce:active:scale-100'
    : 'folder-card group relative flex h-52 w-full flex-col overflow-hidden rounded-ui border border-[var(--monos-card-border)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,var(--monos-card-bg))] px-4 py-4 text-left [box-shadow:var(--monos-card-shadow)] transition active:scale-[0.98] motion-reduce:active:scale-100 sm:hover:-translate-y-0.5 sm:motion-reduce:hover:translate-y-0 sm:hover:shadow-overlay';
</script>

<div
  class="touch-card h-full w-full"
  role="presentation"
  use:longPress={{ enabled: compact, onLongPress: handleLongPress }}
>
  <KitCard
    as="button"
    type="button"
    padding="none"
    bare
    data-testid="folder-card"
    data-folder-path={folder?.path || ''}
    class="{cardClass} {dragOver ? 'ring-2 ring-[var(--ui-accent)]' : ''}"
    style={cardStyle}
    on:click={() => dispatch('open', folder)}
    on:pointerdown={() => dispatch('prefetch', folder)}
    on:mouseenter={() => dispatch('prefetch', folder)}
    on:contextmenu={handleContextMenu}
    on:dragover={handleDragOver}
    on:dragleave={handleDragLeave}
    on:drop={handleDrop}
  >
    {#if hasCustomColor}
      <span class="pointer-events-none absolute inset-0 bg-[var(--folder-tint)] opacity-75 transition group-hover:opacity-100"></span>
      <span class="pointer-events-none absolute inset-0" style="background: radial-gradient(circle at 100% 0%, var(--folder-glow), transparent 62%);"></span>
    {/if}

    <span class="relative flex w-full shrink-0 items-center justify-between gap-2">
      <span
        class="flex h-9 w-9 shrink-0 items-center justify-center rounded-ui bg-[color-mix(in_srgb,var(--folder-accent)_14%,transparent)] text-[var(--folder-accent)]"
        data-testid="folder-card-icon"
      >
        {#if emoji}
          <span class="monos-emoji text-lg leading-none" aria-hidden="true">{emoji}</span>
        {:else}
          <svelte:component this={namedIcon} size="20" strokeWidth="1.7" aria-hidden="true" />
        {/if}
      </span>
      <ChevronRight
        size="16"
        strokeWidth="1.7"
        class="shrink-0 text-[var(--text-tertiary)] transition-transform sm:group-hover:translate-x-0.5"
        aria-hidden="true"
      />
    </span>

    <span class="relative mt-3 block shrink-0 font-serif line-clamp-2 {compact ? 'text-base' : 'text-lg sm:text-xl'} font-bold leading-tight tracking-tight break-words">
      {folder?.name || ''}
    </span>

    <span class="relative mt-2 block shrink-0 font-note-body line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
      {#if previewText}
        {previewText}
      {:else}
        <span class="italic text-[var(--text-tertiary)]">{$localizedText.app.board.emptyFolderCard}</span>
      {/if}
    </span>

    <span class="relative mt-auto flex w-full min-w-0 shrink-0 items-center gap-2 pt-2">
      {#if (folder?.subfolderCount || 0) > 0}
        <span class="min-w-0 truncate rounded-ui bg-[color-mix(in_srgb,var(--ui-accent)_10%,transparent)] px-2 py-0.5 text-[length:var(--text-whisper)] font-medium leading-tight text-[var(--ui-accent-text)]">
          {$localizedText.app.board.folderCount(folder.subfolderCount)}
        </span>
      {/if}
      <span class="ml-auto shrink-0 text-right text-[length:var(--text-whisper)] tabular-nums text-[var(--text-tertiary)]">
        {$localizedText.app.board.noteCount(folder?.noteCount || 0)}
      </span>
    </span>
  </KitCard>
</div>

<style>
  .touch-card {
    content-visibility: auto;
    /* The lift and the shadow of a hovered card step outside its box, and the containment would cut them off. */
    overflow-clip-margin: 24px;
    contain-intrinsic-size: auto 208px;
    contain: layout style;
  }
</style>
