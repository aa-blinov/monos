<script>
  import { collapse } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import FileTree from './FileTree.svelte';
  import { localizedText } from '../lib/strings.js';

  export let tree = null;
  export let isLoading = false;
  export let error = '';
  export let isDragOverRoot = false;
  export let selectedPath = null;
  export let selectedPaths = new Set();
  export let expandedPaths = new Set();
  export let sharedFolders = new Set();
  export let publishedFolders = new Set();
  export let cloudScale = false;
  export let onBackgroundRightClick = () => {};
  export let onRootDragOver = () => {};
  export let onRootDragLeave = () => {};
  export let onRootDrop = () => {};

  const dispatch = createEventDispatcher();
</script>

<div
  in:collapse out:collapse
  data-testid="tree-drop-zone"
  class="{cloudScale ? 'rounded-ui' : 'h-full overflow-y-auto overscroll-contain pr-2'}"
  class:bg-[var(--border-subtle)]={isDragOverRoot}
  role="presentation"
  on:contextmenu|self={onBackgroundRightClick}
  on:dragover={onRootDragOver}
  on:dragleave={onRootDragLeave}
  on:drop={onRootDrop}
>
  {#if isLoading}
    <div class="monos-loader-fade space-y-2 px-3 py-2" role="status">
      <div class="h-4 w-3/4 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
      <div class="h-4 w-1/2 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
      <div class="h-4 w-2/3 rounded-ui bg-[color-mix(in_srgb,var(--text-tertiary)_14%,transparent)]"></div>
      <span class="sr-only">{$localizedText.sidebar.loading}</span>
    </div>
  {:else if tree}
    <div class={cloudScale ? 'space-y-0.5' : 'space-y-0.5 lg:space-y-1'}>
      {#if isDragOverRoot}
        <div
          class="mx-2 rounded-ui border-2 border-dashed border-[color-mix(in_srgb,var(--text-secondary)_30%,transparent)] py-3 text-center"
          role="presentation"
          on:dragover|preventDefault
          on:drop={onRootDrop}
        >
          <span class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.sidebar.dropToRoot}</span>
        </div>
      {/if}
      {#if (tree.children || []).length === 0 && !tree.children_has_more && !isDragOverRoot}
        {#if cloudScale}
          <p class="px-2 py-2 text-xs text-[var(--text-tertiary)]" data-testid="sidebar-empty-hint">{$localizedText.sidebar.emptyTitle}</p>
        {:else}
          <div class="flex flex-col items-start gap-2 px-3 py-6" data-testid="sidebar-empty-hint">
            <p class="text-sm font-medium text-[var(--text-primary)]">{$localizedText.sidebar.emptyTitle}</p>
            <p class="text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.sidebar.emptyHint}</p>
            <Button
              variant="text"
              size="sm"
              type="button"
              data-testid="sidebar-empty-create"
              class="mt-1 self-end !px-0"
              on:click={() => dispatch('openCreateNote')}
            >
              {$localizedText.sidebar.emptyAction}
            </Button>
          </div>
        {/if}
      {:else}
        {#each tree.children || [] as node (node.path)}
          <FileTree
            {node}
            {selectedPath}
            {selectedPaths}
            {expandedPaths}
            {sharedFolders}
            {publishedFolders}
            searchMode={false}
            {cloudScale}
            expanded={expandedPaths.has(node.path)}
            on:navigate
            on:toggleSelect
            on:toggleExpand
            on:rightClick
            on:moveFile
            on:loadMoreChildren
          />
        {/each}
        {#if tree.children_has_more}
          <Button
            variant="text"
            size="sm"
            type="button"
            disabled={tree.children_loading}
            data-testid="tree-root-more"
            class="min-h-8 w-full justify-start px-2 text-[length:var(--text-whisper)] normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            on:click={() => dispatch('loadMoreChildren', { path: 'notes' })}
          >{$localizedText.sidebar.loadMoreChildren(tree.children.length, tree.children_total)}</Button>
        {/if}
      {/if}
    </div>
  {:else if error && cloudScale}
    <div class="flex flex-col items-center justify-center gap-2 px-3 py-4 text-center" data-testid="sidebar-tree-error">
      <span class="text-xs text-[var(--red-text)]">{error}</span>
      <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => dispatch('retry')}>{$localizedText.cloud.retry}</Button>
    </div>
  {:else}
    <div class="flex items-center justify-center {cloudScale ? 'h-20' : 'h-32'}">
      <span class="text-xs uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.sidebar.empty}</span>
    </div>
  {/if}
</div>
