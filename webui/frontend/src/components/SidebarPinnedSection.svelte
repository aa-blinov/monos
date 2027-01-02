<script>
  import { collapse } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button, SidebarItem, SidebarSection } from '@monos/ui';
  import { ChevronRight, Pin } from 'lucide-svelte';
  import { writeNoteDragPayload } from '../lib/drag-payload.js';
  import { localizedText } from '../lib/strings.js';

  export let notes = [];
  export let visibleNotes = [];
  export let collapsed = false;
  export let expanded = false;
  export let mobile = false;
  export let cloudStyle = false;
  export let previewLimit = 3;

  const dispatch = createEventDispatcher();
</script>

{#if notes.length > 0}
  {#if cloudStyle}
    <div class="mt-2">
      <button
        type="button"
        data-testid="pinned-toggle"
        aria-expanded={!collapsed}
        on:click={() => dispatch('toggleCollapsed')}
        class="flex h-7 w-full items-center gap-1 rounded-ui px-2 text-xs font-medium text-[var(--text-tertiary)] transition hover:text-[var(--text-primary)]"
      >
        <ChevronRight size="12" strokeWidth="1.7" class="shrink-0 transition-transform {!collapsed ? 'rotate-90' : ''}" aria-hidden="true" />
        <span class="truncate">{$localizedText.sidebar.pinned}</span>
      </button>
      {#if !collapsed}
        <div in:collapse out:collapse data-testid="pinned-list" class="space-y-0.5">
          {#each visibleNotes as note (note.path)}
            <SidebarItem
              draggable="true"
              on:dragstart={(event) => writeNoteDragPayload(event.dataTransfer, [note.path])}
              on:click={() => dispatch('select', { path: note.path, name: note.name, isDir: false })}
              on:contextmenu={(event) => {
                event.preventDefault();
                dispatch('contextMenu', { x: event.clientX, y: event.clientY, path: note.path, name: note.name, isDir: false });
              }}
              class={mobile ? 'min-h-11 gap-2' : 'min-h-8 gap-2'}
            >
              <svelte:fragment slot="icon">
                <Pin size="14" strokeWidth="1.7" class="shrink-0 text-[var(--monos-cta)]" aria-hidden="true" />
              </svelte:fragment>
              <span class="truncate">{note.name}</span>
            </SidebarItem>
          {/each}
          {#if mobile && notes.length > previewLimit}
            <Button
              variant="text"
              size="sm"
              type="button"
              data-testid="pinned-more"
              class="min-h-8 w-full justify-start px-2 text-[length:var(--text-whisper)] normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              on:click={() => dispatch('toggleExpanded')}
            >
              {expanded ? $localizedText.sidebar.pinnedFewer : $localizedText.sidebar.pinnedMore(notes.length)}
            </Button>
          {/if}
        </div>
      {/if}
    </div>
  {:else}
    <SidebarSection
      title={$localizedText.sidebar.pinned}
      count={notes.length}
      collapsible
      open={!collapsed}
      toggleTestid="pinned-toggle"
      bodyTestid="pinned-list"
      on:toggle={() => dispatch('toggleCollapsed')}
      class="monos-calm-section mb-2 shrink-0 px-4"
    >
      <div class="space-y-1 pr-2 max-sm:max-h-none max-sm:overflow-visible max-h-[32vh] overflow-y-auto">
        {#each visibleNotes as note (note.path)}
          <SidebarItem
            draggable="true"
            on:dragstart={(event) => writeNoteDragPayload(event.dataTransfer, [note.path])}
            on:click={() => dispatch('select', { path: note.path, name: note.name, isDir: false })}
            on:contextmenu={(event) => {
              event.preventDefault();
              dispatch('contextMenu', { x: event.clientX, y: event.clientY, path: note.path, name: note.name, isDir: false });
            }}
          >
            <div class="truncate text-xs font-medium tracking-tight">{note.name}</div>
          </SidebarItem>
        {/each}
        {#if mobile && notes.length > previewLimit}
          <Button
            variant="text"
            size="sm"
            type="button"
            data-testid="pinned-more"
            class="min-h-8 w-full justify-start px-2 text-[length:var(--text-whisper)] normal-case tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            on:click={() => dispatch('toggleExpanded')}
          >
            {expanded ? $localizedText.sidebar.pinnedFewer : $localizedText.sidebar.pinnedMore(notes.length)}
          </Button>
        {/if}
      </div>
    </SidebarSection>
  {/if}
{/if}
