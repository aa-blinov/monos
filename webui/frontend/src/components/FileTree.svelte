<script>
  import { collapse } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button, IconButton, SidebarItem } from '@monos/ui';
  import { displayFolderName, locale, localizedText } from '../lib/strings.js';
  import { longPress } from '../lib/mobile-gestures.js';
  import { Icon, pickerIconMap } from '../lib/tree-icons.js';
  import { isEmojiIcon } from '../lib/icons.js';
  import { NOTE_LINK_DRAG_TYPE, noteLinkPayload } from '../lib/drag-payload.js';
  import { writeNoteDragPayload, readNoteDragPayload } from '../lib/drag-payload.js';

  const dispatch = createEventDispatcher();

  export let node;
  export let expanded = false;
  export let expandedPaths = new Set();
  export let searchMode = false;
  export let selectedPath = null;
  export let selectedPaths = new Set();
  export let sharedFolders = new Set();
  export let publishedFolders = new Set();
  export let cloudScale = false;

  let isExpanded = expanded;
  let _manualToggle = false;
  let isDragging = false;
  let isDragOver = false;

  $: if (!_manualToggle && isExpanded !== expanded) isExpanded = expanded;
  $: if (selectedPath) _manualToggle = false;
  $: fileName = node.is_dir && /^(notes\/)?[^/]+$/.test(node.path) ? displayFolderName(node.name, $localizedText) : formatFileName(node.name);
  $: noteSelected = !node.is_dir && selectedPaths.has(node.path);
  $: active = noteSelected || (selectedPaths.size === 0 && selectedPath === node.path);
  $: hasColor = !!(node.color && typeof node.color === 'string');
  $: accentStyle = hasColor ? `--tree-color: ${node.color};` : '';
  // When the row is the active selection, paint its background with the note
  // color (mirrors the dashboard NoteCard tint). When no color is set we fall
  // back to the generic subtle background so selected rows stay visible.
  $: activeBgStyle = active && hasColor
    ? `background: color-mix(in srgb, ${node.color} 18%, transparent); ${accentStyle}`
    : accentStyle;

  function formatFileName(name = '') {
    return name.replace(/\.md$/i, '');
  }

  function toggle() {
    _manualToggle = true;
    isExpanded = !isExpanded;
    dispatch('toggleExpand', { path: node.path, expanded: isExpanded });
  }

  function handleSelect(event) {
    if (node.is_dir) {
      toggle();
      return;
    }
    if (event?.metaKey || event?.ctrlKey) {
      dispatch('toggleSelect', { path: node.path, name: node.name, isDir: false });
      return;
    }
    dispatch('navigate', { path: node.path, name: node.name, isDir: node.is_dir });
  }

  function onRightClick(e) {
    e.preventDefault();
    dispatch('rightClick', {
      x: e.clientX,
      y: e.clientY,
      path: node.path,
      name: node.name,
      isDir: node.is_dir
    });
  }

  function openRowActions(event) {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    dispatch('rightClick', {
      x: rect.right,
      y: rect.bottom,
      path: node.path,
      name: node.name,
      isDir: node.is_dir,
    });
  }

  function handleLongPress({ x, y }) {
    dispatch('rightClick', {
      x,
      y,
      path: node.path,
      name: node.name,
      isDir: node.is_dir,
    });
  }

  // A button already turns Enter and Space into a click, so the row needs no keydown of
  // its own for them (a second handler toggled a folder twice and looked dead). The
  // context menu had only a mouse route; the Menu key and Shift+F10 open it here.
  function onKeyboardMenu(e) {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    dispatch('rightClick', {
      x: rect.left + 24,
      y: rect.bottom,
      path: node.path,
      name: node.name,
      isDir: node.is_dir,
      byKeyboard: true,
    });
  }

  function handleDragStart(e) {
    isDragging = true;
    const dragPaths = !node.is_dir && selectedPaths.has(node.path)
      ? [...selectedPaths]
      : [node.path];
    writeNoteDragPayload(e.dataTransfer, dragPaths, node.is_dir ? 'move' : 'copyMove');
    if (!node.is_dir) {
      e.dataTransfer.setData(NOTE_LINK_DRAG_TYPE, JSON.stringify(noteLinkPayload(node)));
    }
  }

  function handleDragEnd() {
    isDragging = false;
  }

  function handleDragOver(e) {
    if (node.is_dir) {
      e.preventDefault();
      isDragOver = true;
      e.dataTransfer.dropEffect = 'move';
    }
  }

  function handleDragLeave() {
    isDragOver = false;
  }

  function handleDrop(e) {
    if (node.is_dir) {
      e.preventDefault();
      isDragOver = false;
      const sourcePath = e.dataTransfer.getData('text/plain');
      const sourcePaths = readNoteDragPayload(e.dataTransfer, sourcePath);
      const fromBoard = e.dataTransfer?.getData?.('application/x-monos-source') === 'board';
      if (sourcePath !== node.path) {
        dispatch('moveFile', { sourcePath, sourcePaths, targetPath: node.path, fromBoard });
      }
    }
  }

</script>

<div in:collapse out:collapse class="group text-sm {cloudScale ? '' : 'lg:text-xs'}">
  <div
    class="touch-row group/row flex min-w-0 items-center gap-0.5"
    role="presentation"
    use:longPress={{ enabled: true, onLongPress: handleLongPress }}
  >
  <SidebarItem
    active={active}
    class="min-w-0 flex-1 {cloudScale ? '' : 'lg:text-xs'} {isDragging ? 'opacity-40' : ''} {isDragOver && node.is_dir ? 'bg-surface' : ''}"
    style={activeBgStyle}
    aria-expanded={node.is_dir ? String(isExpanded) : undefined}
    data-tooltip={fileName}
    data-tooltip-position="right"
    data-tooltip-overflow
    draggable={node.path !== 'notes'}
    on:click={handleSelect}
    on:contextmenu={onRightClick}
    on:keydown={onKeyboardMenu}
    on:dragstart={handleDragStart}
    on:dragend={handleDragEnd}
    on:dragover={handleDragOver}
    on:dragleave={handleDragLeave}
    on:drop={handleDrop}
  >
    <span slot="icon" class="flex shrink-0 items-center gap-2">
      {#if node.is_dir}
        <span class="flex h-4 w-4 items-center justify-center" style="color: {node.color || ''}">
          <Icon.ChevronRight class="{cloudScale ? 'h-3.5 w-3.5' : 'h-3 w-3'} transition-transform {isExpanded ? 'rotate-90' : ''}" strokeWidth="1.7" aria-hidden="true" />
        </span>
        {#if isEmojiIcon(node.icon)}
          <span class="monos-emoji flex h-4 w-4 items-center justify-center text-sm leading-none" aria-hidden="true" data-testid="tree-node-emoji">{node.icon}</span>
        {:else if node.icon && pickerIconMap[node.icon]}
          <span class="flex h-4 w-4 items-center justify-center" style="color: {node.color || ''}">
            <svelte:component this={pickerIconMap[node.icon]} size={cloudScale ? '16' : '14'} strokeWidth="1.7" aria-hidden="true" />
          </span>
        {/if}
      {:else}
        {#if isEmojiIcon(node.icon)}
          <span class="monos-emoji flex h-4 w-4 items-center justify-center text-sm leading-none" aria-hidden="true" data-testid="tree-node-emoji">{node.icon}</span>
        {:else if node.icon && pickerIconMap[node.icon]}
          <span class="flex h-4 w-4 items-center justify-center" style="color: {node.color || ''}">
            <svelte:component this={pickerIconMap[node.icon]} size={cloudScale ? '16' : '14'} strokeWidth="1.7" aria-hidden="true" />
          </span>
        {:else}
          <Icon.FileText class="{cloudScale ? 'h-4 w-4' : 'h-3 w-3'} shrink-0 opacity-45" strokeWidth="1.7" aria-hidden="true" />
        {/if}
      {/if}
    </span>

    <span class="truncate {node.is_dir ? 'font-medium' : ''}">{fileName}</span>

    <span slot="trailing" class="flex shrink-0 items-center gap-1">
      {#if node.is_dir && sharedFolders.has(node.path)}
        <span title={$locale === 'ru' ? 'Общая папка' : 'Shared folder'} data-testid="tree-folder-shared" class="inline-flex text-[var(--text-tertiary)]">
          <Icon.Users size={cloudScale ? '14' : '12'} strokeWidth="1.7" aria-hidden="true" />
        </span>
      {/if}
      {#if node.is_dir && publishedFolders.has(node.path)}
        <span title={$locale === 'ru' ? 'Опубликованный раздел' : 'Published section'} data-testid="tree-folder-published" class="inline-flex text-[var(--text-tertiary)]">
          <Icon.Globe size={cloudScale ? '14' : '12'} strokeWidth="1.7" aria-hidden="true" />
        </span>
      {/if}
    </span>
  </SidebarItem>
  <IconButton
    bare
    type="button"
    data-testid="tree-row-actions"
    label={$localizedText.sidebar.context.actionsFor(fileName)}
    class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] lg:h-7 lg:w-0 lg:overflow-hidden lg:opacity-0 lg:pointer-events-none lg:group-hover/row:w-7 lg:group-hover/row:opacity-100 lg:group-hover/row:pointer-events-auto lg:focus-visible:w-7 lg:focus-visible:opacity-100 lg:focus-visible:pointer-events-auto"
    on:click={openRowActions}
  >
    <Icon.MoreHorizontal size="16" strokeWidth="1.7" aria-hidden="true" />
  </IconButton>
  </div>

  {#if node.is_dir && isExpanded && node.children}
    <div in:collapse out:collapse class="ml-2.5 border-l border-[var(--monos-hairline)] pl-1.5 lg:ml-3 lg:pl-2">
      <!-- A refresh keeps stale rows usable; only an empty folder needs the placeholder. -->
      {#if node.children_loading && node.children.length === 0}
        <div class="px-2 py-1 text-xs text-[var(--text-tertiary)]" role="status">{$localizedText.sidebar.loading}</div>
      {:else}
        {#each node.children as child (child.path)}
          <svelte:self
            node={child}
            {selectedPath}
            {selectedPaths}
            {expandedPaths}
            {sharedFolders}
            {publishedFolders}
            {cloudScale}
            {searchMode}
            expanded={searchMode || expandedPaths.has(child.path)}
            on:navigate={(e) => dispatch('navigate', e.detail)}
            on:toggleSelect
            on:toggleExpand
            on:rightClick
            on:moveFile
            on:loadMoreChildren
          />
        {/each}
        {#if node.children_has_more}
          <Button
            variant="text"
            size="sm"
            type="button"
            disabled={node.children_loading}
            class="min-h-8 w-full justify-start px-2 text-[length:var(--text-whisper)] normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            on:click={() => dispatch('loadMoreChildren', { path: node.path })}
          >{$localizedText.sidebar.loadMoreChildren(node.children.length, node.children_total)}</Button>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  /* Selected note with a color: the inline style already sets a tinted
     background. Nothing extra to do here. */
</style>
