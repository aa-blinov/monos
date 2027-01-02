<script>
  /**
   * Everything that is not a place of its own: the map, favourites, tags, attachments, the notes table, saved
   * searches, templates, and the trash at the very end. It sits first in the sidebar's foot, so the foot
   * itself keeps three rows (Library, Terminal, Settings) on a phone as well as on a desktop. It was "Other":
   * a word that promised nothing, so the map and the templates behind it were never looked for.
   *
   * The Library row expands its places in place, under itself, instead of opening a popover menu over the
   * foot: the places stay visible while the reader scans them, the open one is already marked where it
   * stands, and picking one folds the list back. The row carries the active surface only while the reader
   * actually stands in one of these places — expanded alone is not a place, and Settings never shares the
   * mark with it: App clears currentPlace on the settings route, so at most one foot row is filled at a time
   * (the terminal's pressed fill is a panel state, not a place, and may stand beside it).
   */
  import { collapse } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Icon } from '../lib/tree-icons.js';
  import { locale, localizedText } from '../lib/strings.js';
  import { SidebarItem } from '@monos/ui';

  export let mobile = false;
  export let showTagsLink = false;
  export let showPropertiesLink = false;
  export let showSavedSearchesLink = false;
  export let showTasksLink = false;
  export let showSharedLink = false;
  /** The place the open screen is, so the row and the list say where the reader stands; empty on a note. */
  export let currentPlace = '';

  const dispatch = createEventDispatcher();
  let expanded = false;

  $: places = [
    { value: 'openMap', label: $localizedText.map.sidebar, icon: Icon.Waypoints, testid: 'open-map' },
    { value: 'openFavorites', label: $localizedText.favorites.sidebar, icon: Icon.Star, testid: 'open-favorites' },
    showTagsLink
      ? { value: 'openTags', label: $localizedText.tags.title, icon: Icon.Hash, testid: 'open-tags' }
      : null,
    {
      value: 'openAttachments',
      label: $localizedText.attachments.sidebar,
      icon: Icon.Paperclip,
      testid: 'open-attachments',
    },
    showPropertiesLink
      ? { value: 'openProperties', label: $localizedText.properties.sidebar, icon: Icon.SlidersHorizontal, testid: 'open-properties' }
      : null,
    showSavedSearchesLink
      ? { value: 'openSavedSearches', label: $localizedText.savedSearches.title, icon: Icon.Bookmark, testid: 'open-saved-searches' }
      : null,
    { value: 'openTemplatesManager', label: $localizedText.sidebar.templates, icon: Icon.LayoutTemplate, testid: 'open-templates' },
    showTasksLink
      ? { value: 'openTasks', label: $localizedText.sidebar.tasks, icon: Icon.CheckSquare, testid: 'open-tasks' }
      : null,
    { value: 'openCalendar', label: $locale === 'ru' ? 'Календарь' : 'Calendar', icon: Icon.Calendar, testid: 'open-calendar' },
    showSharedLink
      ? { value: 'openShared', label: $localizedText.sidebar.shared, icon: Icon.Users, testid: 'open-shared' }
      : null,
    { separator: true },
    { value: 'openTrash', label: $localizedText.sidebar.trash, icon: Icon.Trash2, testid: 'open-trash', danger: true },
  ].filter(Boolean);

  function pick(action) {
    dispatch(action);
    expanded = false;
    // The phone opens the chosen place over the sidebar, so the sidebar steps aside after the action is on
    // its way; closing first could take the list, and the action with it, out of the page.
    if (mobile) dispatch('picked');
  }

  let rootEl;
  function collapseOnEscape(event) {
    if (event.key !== 'Escape' || !expanded) return;
    // Only while focus is inside this block: an Escape belonging to the editor or a dialog is theirs.
    if (!rootEl?.contains(event.target)) return;
    expanded = false;
    rootEl.querySelector('[data-testid="open-more"]')?.focus();
  }
</script>

<svelte:window on:keydown={collapseOnEscape} />

<div bind:this={rootEl}>
  <SidebarItem
    data-testid="open-more"
    active={Boolean(currentPlace)}
    aria-expanded={expanded}
    aria-controls="library-places"
    on:click={() => { expanded = !expanded; }}
    class={mobile ? 'min-h-11 gap-4' : ''}
  >
    <svelte:fragment slot="icon">
      <Icon.LayoutGrid size={mobile ? 20 : 16} strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
    </svelte:fragment>
    <span class="truncate">{$localizedText.sidebar.more}</span>
    <svelte:fragment slot="trailing">
      <Icon.ChevronRight
        size={mobile ? 16 : 14}
        strokeWidth="1.7"
        class="shrink-0 transition-transform {expanded ? 'rotate-90' : ''}"
        aria-hidden="true"
      />
    </svelte:fragment>
  </SidebarItem>
  {#if expanded}
    <div
      in:collapse out:collapse
      id="library-places"
      data-testid="more-menu"
      role="group"
      aria-label={$localizedText.sidebar.more}
      class="flex max-h-[36vh] flex-col gap-0.5 overflow-y-auto py-0.5"
    >
      {#each places as item (item.testid || 'separator')}
        {#if item.separator}
          <div role="separator" class="mx-2 my-1 border-t border-[var(--border-subtle)]"></div>
        {:else}
          <SidebarItem
            data-testid={item.testid}
            active={item.value === currentPlace}
            on:click={() => pick(item.value)}
            class={mobile ? 'min-h-11 gap-4' : ''}
          >
            <svelte:fragment slot="icon">
              {#if item.value === currentPlace}
                <Icon.Check size={mobile ? 20 : 16} strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
              {:else}
                <svelte:component this={item.icon} size={mobile ? 20 : 16} strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
              {/if}
            </svelte:fragment>
            <span class="truncate {item.danger ? 'text-[var(--red-text)]' : ''}">{item.label}</span>
          </SidebarItem>
        {/if}
      {/each}
    </div>
  {/if}
</div>
