<script>
  import { createEventDispatcher, onMount } from 'svelte';
  import { Button } from '@monos/ui';
  import FilterSheet from './FilterSheet.svelte';
  import PageLoader from './PageLoader.svelte';
  import { Check, CheckSquare, Repeat, SlidersHorizontal, Square, CalendarDays, AlertCircle } from 'lucide-svelte';
  import { createIsPhoneStore } from '../lib/viewport.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { getViewCache, setViewCache } from '../lib/cloud/view-cache.js';
  import { displayFolderName, localizedText, locale } from '../lib/strings.js';
  import { dueLabel } from '../lib/frontmatter.js';

  const dispatch = createEventDispatcher();
  const phoneViewport = createIsPhoneStore();
  const cachedTasks = getViewCache('tasks');
  let loading = !cachedTasks;
  let error = '';
  let items = Array.isArray(cachedTasks?.items) ? cachedTasks.items : [];
  let counts = cachedTasks?.counts || { overdue: 0, today: 0, upcoming: 0, openChecklists: 0, completed: 0 };
  let filter = 'all'; // 'all' | 'overdue' | 'today' | 'upcoming' | 'completed'
  let filterSheetOpen = false;
  let loadSeq = 0;

  $: isRu = $locale === 'ru';
  function pluralRu(n, one, few, many) {
    const abs = Math.abs(Number(n) || 0) % 100;
    const mod10 = abs % 10;
    if (abs >= 11 && abs <= 19) return many;
    if (mod10 === 1) return one;
    if (mod10 >= 2 && mod10 <= 4) return few;
    return many;
  }
  $: labels = isRu
    ? {
        title: 'Задачи и сроки',
        empty: 'Нет задач или заметок со сроком. Добавьте чекбокс «- [ ]» или дату срока в заметку',
        all: 'Все',
        overdue: 'Просрочено',
        today: 'Сегодня',
        upcoming: 'Скоро',
        completed: 'Готово',
        filterTitle: 'Фильтр задач',
        openNote: 'Открыть',
        todoBadge: 'Задача',
        openItems: (n) => `${n} ${pluralRu(n, 'открытый пункт', 'открытых пункта', 'открытых пунктов')}`,
        emptyFiltered: 'В этом разделе задач нет',
        markComplete: 'Отметить выполненной',
        markIncomplete: 'Снять отметку выполнения',
        checkTask: 'Отметить пункт выполненным',
        uncheckTask: 'Снять отметку пункта',
        errLoad: 'Не удалось загрузить задачи',
        errUpdate: 'Не удалось обновить задачу',
      }
    : {
        title: 'Tasks and due dates',
        empty: 'No tasks or due notes yet. Add a "- [ ]" checklist or due date inside any note',
        all: 'All',
        overdue: 'Overdue',
        today: 'Today',
        upcoming: 'Upcoming',
        completed: 'Completed',
        filterTitle: 'Filter tasks',
        openNote: 'Open',
        todoBadge: 'To-Do',
        openItems: (n) => `${n} ${n === 1 ? 'open item' : 'open items'}`,
        emptyFiltered: 'No tasks in this view',
        markComplete: 'Mark complete',
        markIncomplete: 'Mark incomplete',
        checkTask: 'Check task',
        uncheckTask: 'Uncheck task',
        errLoad: 'Failed to load tasks',
        errUpdate: 'Failed to update task',
      };

  let readyDispatched = false;
  function emitReady() {
    if (readyDispatched) return;
    readyDispatched = true;
    dispatch('ready');
  }

  async function loadTasks({ silent = false } = {}) {
    const seq = ++loadSeq;
    if (!silent && items.length === 0) loading = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode === 'cloud') {
        const data = await runtime.adapter.cloudGet('/api/cloud/tasks');
        if (seq !== loadSeq) return;
        items = Array.isArray(data?.items) ? data.items : [];
        counts = data?.counts || counts;
        setViewCache('tasks', { items, counts });
      } else {
        items = [];
      }
    } catch (err) {
      if (seq === loadSeq) error = err?.body?.detail || err?.message || labels.errLoad;
    } finally {
      if (seq === loadSeq) {
        loading = false;
        emitReady();
      }
    }
  }

  async function toggleChecklist(item, task) {
    const prevItems = items;
    const prevCounts = counts;
    const nextChecked = !task.checked;
    items = items.map((entry) => (
      entry.id !== item.id
        ? entry
        : {
            ...entry,
            tasks: entry.tasks.map((t) => (t.lineIndex === task.lineIndex ? { ...t, checked: nextChecked } : t)),
          }
    ));
    counts = { ...counts, openChecklists: Math.max(0, Number(counts.openChecklists || 0) + (nextChecked ? -1 : 1)) };
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      await runtime.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(item.id)}/toggle-task`, {
        lineIndex: task.lineIndex,
        checked: nextChecked,
      });
      await loadTasks({ silent: true });
    } catch (err) {
      items = prevItems;
      counts = prevCounts;
      error = err?.body?.detail || err?.message || labels.errUpdate;
    }
  }

  async function toggleTodoDone(item) {
    const prevItems = items;
    const nextDone = !item.todoCompleted;
    items = items.map((entry) => (entry.id === item.id ? { ...entry, todoCompleted: nextDone } : entry));
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      await runtime.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(item.id)}/toggle-task`, {
        todoCompleted: nextDone,
      });
      await loadTasks({ silent: true });
    } catch (err) {
      items = prevItems;
      error = err?.body?.detail || err?.message || labels.errUpdate;
    }
  }

  function formatDue(due) {
    return dueLabel(due, new Date(), {
      overdue: (d) => $localizedText.editor.dueOverdue(d),
      today: $localizedText.editor.dueToday,
      tomorrow: $localizedText.editor.dueTomorrow,
      inDays: (d) => $localizedText.editor.dueInDays(d),
      onDate: (date) => new Intl.DateTimeFormat($locale === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'short' }).format(date),
    });
  }

  const isCompletedItem = (item) => Boolean(item.todoCompleted || (item.tasks.length > 0 && item.tasks.every((t) => t.checked)));
  $: completedItemsCount = items.filter(isCompletedItem).length;
  $: overdueItemsCount = items.filter((item) => !isCompletedItem(item) && item.dueStatus === 'overdue').length;
  $: todayItemsCount = items.filter((item) => !isCompletedItem(item) && item.dueStatus === 'today').length;
  $: upcomingItemsCount = items.filter((item) => !isCompletedItem(item) && (item.dueStatus === 'soon' || item.dueStatus === 'later')).length;

  $: filtered = items.filter((item) => {
    if (filter === 'completed') return isCompletedItem(item);
    if (filter === 'overdue') return !isCompletedItem(item) && item.dueStatus === 'overdue';
    if (filter === 'today') return !isCompletedItem(item) && item.dueStatus === 'today';
    if (filter === 'upcoming') return !isCompletedItem(item) && (item.dueStatus === 'soon' || item.dueStatus === 'later');
    return true;
  });

  const TASK_TABS = ['all', 'overdue', 'today', 'upcoming', 'completed'];
  $: taskTabs = [
    { id: 'all', label: labels.all, count: items.length },
    { id: 'overdue', label: labels.overdue, count: overdueItemsCount },
    { id: 'today', label: labels.today, count: todayItemsCount },
    { id: 'upcoming', label: labels.upcoming, count: upcomingItemsCount },
    { id: 'completed', label: labels.completed, count: completedItemsCount },
  ];
  $: activeTaskTab = taskTabs.find((tab) => tab.id === filter) || taskTabs[0];

  function handleTabKeydown(event) {
    const idx = TASK_TABS.indexOf(filter);
    if (idx < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (idx + 1) % TASK_TABS.length;
    else if (event.key === 'ArrowLeft') next = (idx - 1 + TASK_TABS.length) % TASK_TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TASK_TABS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    filter = TASK_TABS[next];
    event.currentTarget?.querySelectorAll?.('[role="tab"]')[next]?.focus?.();
  }

  onMount(() => { void loadTasks(); });
</script>

<div class="h-full overflow-y-auto px-4 pt-2 pb-4 sm:py-6 lg:px-12 lg:py-8" data-testid="tasks-view">
<div class="mx-auto flex w-full max-w-4xl flex-col gap-4">
  <div class="flex items-center justify-between gap-2 sm:flex-wrap sm:gap-3">
    <div class="min-w-0">
      <h1 class="font-serif text-3xl font-bold tracking-tight text-[var(--text-primary)]">{labels.title}</h1>
      <p class="mt-0.5 min-h-4 text-xs text-[var(--text-tertiary)]">
        {#if !loading || items.length > 0}{labels.openItems(counts.openChecklists)}{/if}
      </p>
    </div>
    {#if $phoneViewport}
      <button
        type="button"
        data-testid="tasks-filters-trigger"
        aria-haspopup="dialog"
        aria-expanded={filterSheetOpen}
        class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-ui px-2.5 text-xs font-medium normal-case tracking-normal transition {filter !== 'all' ? 'monos-pill-active text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        on:click={() => { filterSheetOpen = true; }}
      >
        <SlidersHorizontal size="14" strokeWidth="1.7" aria-hidden="true" />
        <span>{activeTaskTab.label}{#if !loading || items.length > 0} ({activeTaskTab.count}){/if}</span>
      </button>
      <FilterSheet
        bind:open={filterSheetOpen}
        title={labels.filterTitle}
        testId="tasks-filter-sheet"
        canReset={filter !== 'all'}
        on:reset={() => { filter = 'all'; filterSheetOpen = false; }}
      >
        <div class="space-y-1.5" role="radiogroup" aria-label={labels.title}>
          {#each taskTabs as tab (tab.id)}
            <button
              type="button"
              role="radio"
              aria-checked={filter === tab.id}
              data-testid={`tasks-filter-option-${tab.id}`}
              class="flex h-10 w-full items-center justify-between gap-2 rounded-ui px-3 text-left text-xs font-medium transition {filter === tab.id ? 'monos-pill-active font-semibold text-[var(--text-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
              on:click={() => { filter = tab.id; filterSheetOpen = false; }}
            >
              <span>{tab.label}</span>
              <span class="flex items-center gap-2">
                {#if !loading || items.length > 0}
                  <span class="tabular-nums text-[var(--text-tertiary)]">{tab.count}</span>
                {/if}
                {#if filter === tab.id}
                  <Check size="14" strokeWidth="1.7" class="shrink-0 text-[var(--ui-accent-text)]" aria-hidden="true" />
                {/if}
              </span>
            </button>
          {/each}
        </div>
      </FilterSheet>
    {:else}
    <div class="flex max-w-full flex-wrap items-center gap-1 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-1 sm:flex-nowrap" role="tablist" aria-label={labels.title} tabindex="-1" on:keydown={handleTabKeydown}>
      {#each taskTabs as tab (tab.id)}
        <button
          type="button"
          role="tab"
          aria-selected={filter === tab.id}
          class="inline-flex h-9 max-sm:min-h-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-ui px-2 text-xs font-medium normal-case tracking-normal transition sm:h-7 sm:px-2.5 {filter === tab.id ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => { filter = tab.id; }}
        >
          <span>{tab.label}</span>
          {#if !loading || items.length > 0}
            <span class="tabular-nums text-[var(--text-tertiary)]">{tab.count}</span>
          {/if}
        </button>
      {/each}
    </div>
    {/if}
  </div>

  {#if error}
    <div role="alert" class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
      <span>{error}</span>
      <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => void loadTasks()}>{$localizedText.cloud.retry}</Button>
    </div>
  {/if}

  {#if loading}
    <PageLoader />
  {:else if error && items.length === 0}
    <div></div>
  {:else if filtered.length === 0}
    <div class="rounded-ui border border-dashed border-[var(--border-subtle)] px-6 py-16 text-center">
      <p class="mx-auto max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">{items.length > 0 ? labels.emptyFiltered : labels.empty}</p>
    </div>
  {:else}
    <div class="space-y-3">
      {#each filtered as item (item.id)}
        <article class="rounded-ui border border-[var(--monos-card-border)] bg-[var(--monos-card-bg)] p-4">
          <div class="flex min-w-0 items-start gap-2.5">
            {#if item.todo}
              <button
                type="button"
                class="-ml-2.5 -my-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:-ml-1 sm:my-0 sm:h-6 sm:w-6"
                aria-label={item.todoCompleted ? labels.markIncomplete : labels.markComplete}
                on:click={() => toggleTodoDone(item)}
              >
                {#if item.todoCompleted}
                  <CheckSquare size="16" strokeWidth="1.7" class="text-[var(--monos-cta)]" />
                {:else}
                  <Square size="16" strokeWidth="1.7" />
                {/if}
              </button>
            {/if}
            <div class="min-w-0 flex-1">
              <button
                type="button"
                class="break-words text-left font-serif text-base font-semibold text-[var(--text-primary)] hover:underline {item.todoCompleted ? 'line-through opacity-60' : ''}"
                on:click={() => dispatch('openNote', { id: item.id, path: item.path, name: item.title })}
              >
                {item.title}
              </button>
              <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--text-tertiary)]">
                {#if item.category}<span>{displayFolderName(item.category, $localizedText)}</span>{/if}
                {#if item.due}
                  {@const itemDone = isCompletedItem(item)}
                  <span class="inline-flex items-center gap-1 rounded-ui px-1.5 py-0.5 {item.dueStatus === 'overdue' && !itemDone ? 'bg-[color-mix(in_srgb,var(--red)_14%,transparent)] text-[var(--red-text)]' : item.dueStatus === 'today' && !itemDone ? 'bg-[color-mix(in_srgb,var(--yellow)_18%,transparent)] text-[var(--yellow-text)]' : ''}">
                    {#if item.dueStatus === 'overdue' && !itemDone}<AlertCircle size="12" strokeWidth="1.7" />{:else}<CalendarDays size="12" strokeWidth="1.7" />{/if}
                    {formatDue(item.due)}
                    {#if item.repeat}
                      <Repeat size="12" strokeWidth="1.7" class="ml-0.5 opacity-75" aria-label={item.repeat} />
                    {/if}
                  </span>
                {/if}
              </div>
            </div>
          </div>
          {#if item.tasks.length > 0}
            <ul class="mt-3 space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
              {#each item.tasks as task (`${item.id}-${task.lineIndex}`)}
                <li class="flex items-start gap-2 text-sm leading-6">
                  <button
                    type="button"
                    class="-ml-2.5 -my-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:-ml-1 sm:my-0 sm:h-6 sm:w-6"
                    aria-label={task.checked ? labels.uncheckTask : labels.checkTask}
                    on:click={() => toggleChecklist(item, task)}
                  >
                    {#if task.checked}
                      <CheckSquare size="16" strokeWidth="1.7" class="text-[var(--monos-cta)]" />
                    {:else}
                      <Square size="16" strokeWidth="1.7" />
                    {/if}
                  </button>
                  <span class="min-w-0 break-words {task.checked ? 'text-[var(--text-tertiary)] line-through' : 'text-[var(--text-primary)]'}">{task.text}</span>
                </li>
              {/each}
            </ul>
          {/if}
        </article>
      {/each}
    </div>
  {/if}
</div>
</div>
