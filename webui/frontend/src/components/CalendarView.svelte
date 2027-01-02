<script>
  import { fade } from '../lib/motion.js';
  import { createEventDispatcher, onMount } from 'svelte';
  import { Button, IconButton } from '@monos/ui';
  import { CalendarDays, ChevronLeft, ChevronRight, Plus, Repeat } from 'lucide-svelte';
  import PageLoader from './PageLoader.svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { locale, localizedText } from '../lib/strings.js';
  import {
    isoDay,
    mapNotesAndTasksByDay,
    monthGrid,
    shiftIsoDay,
  } from '../lib/calendar-model.js';

  const dispatch = createEventDispatcher();
  const today = isoDay();
  const initialDate = new Date();
  let viewYear = initialDate.getFullYear();
  let viewMonth = initialDate.getMonth();
  let selectedDay = today;
  let loading = true;
  let error = '';
  let loadFailed = false;
  let notes = [];
  let tasks = [];
  let openingDaily = false;

  const capFirst = (str) => (str ? str[0].toUpperCase() + str.slice(1) : '');
  $: isRu = $locale === 'ru';
  $: weekdays = isRu ? ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  $: monthTitle = capFirst(new Intl.DateTimeFormat(isRu ? 'ru-RU' : 'en-US', { month: 'long', year: 'numeric' }).format(new Date(viewYear, viewMonth, 1)));
  $: cells = monthGrid(viewYear, viewMonth, today);
  $: dayMap = mapNotesAndTasksByDay(notes, tasks);
  $: selectedEntry = dayMap.get(selectedDay) || { dailyNote: null, dueItems: [], hasOverdue: false };
  $: selectedLabel = (() => {
    const [y, m, d] = selectedDay.split('-').map(Number);
    return capFirst(new Intl.DateTimeFormat(isRu ? 'ru-RU' : 'en-US', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(y, m - 1, d)));
  })();

  function shiftMonth(delta) {
    const next = new Date(viewYear, viewMonth + delta, 1);
    viewYear = next.getFullYear();
    viewMonth = next.getMonth();
  }

  function jumpToDay(iso) {
    selectedDay = iso;
    const [y, m] = iso.split('-').map(Number);
    if (y && m) {
      viewYear = y;
      viewMonth = m - 1;
    }
  }

  async function listDailyNotes(adapter) {
    const found = [];
    for (;;) {
      const page = await adapter.listNotes({ folder: 'Daily', limit: 100, offset: found.length });
      found.push(...(page?.notes || []));
      if (!page?.hasMore || !page.notes?.length) return found;
    }
  }

  async function loadData() {
    loading = true;
    error = '';
    loadFailed = false;
    try {
      const runtime = getVaultRuntime();
      const [noteRes, taskRes] = await Promise.all([
        listDailyNotes(runtime.adapter),
        runtime.adapter.cloudGet('/api/cloud/tasks'),
      ]);
      notes = noteRes;
      tasks = Array.isArray(taskRes?.items) ? taskRes.items : [];
    } catch (err) {
      error = err?.body?.detail || (isRu ? 'Не удалось загрузить календарь' : 'Failed to load calendar');
      loadFailed = true;
    } finally {
      loading = false;
      dispatch('ready');
    }
  }

  async function openDailyNote(iso) {
    const existing = dayMap.get(iso)?.dailyNote;
    if (existing) {
      dispatch('openFull', existing);
      return;
    }
    if (openingDaily) return;
    openingDaily = true;
    try {
      const runtime = getVaultRuntime();
      const ref = await runtime.adapter.createNote({
        title: iso,
        category: 'Daily',
        tags: [],
        content: `---\ntitle: "${iso}"\ncategory: "Daily"\ntags: []\n---\n\n# ${iso}\n\n`,
        openIfExists: true,
      });
      if (ref?.id) {
        notes = [...notes, ref];
        dispatch('openFull', ref);
      }
    } catch (err) {
      error = err?.body?.detail || err?.message || (isRu ? 'Не удалось открыть запись дня' : 'Failed to open daily note');
    } finally {
      openingDaily = false;
    }
  }

  onMount(() => {
    void loadData();
  });
</script>

<div class="safe-bottom-scroll h-full overflow-y-auto px-4 py-6 lg:px-12 lg:py-8" data-testid="calendar-view">
  <div class="mx-auto max-w-5xl space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2.5">
        <CalendarDays size="20" strokeWidth="1.7" class="text-[var(--text-secondary)]" aria-hidden="true" />
        <h1 class="font-serif text-3xl tracking-tight text-[var(--text-primary)]">
          {isRu ? 'Календарь и журнал' : 'Calendar and Journal'}
        </h1>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <Button variant="quiet" size="sm" class="normal-case tracking-normal" on:click={() => jumpToDay(shiftIsoDay(today, -1))}>
          {isRu ? 'Вчера' : 'Yesterday'}
        </Button>
        <Button variant="secondary" size="sm" class="normal-case tracking-normal" on:click={() => jumpToDay(today)}>
          {isRu ? 'Сегодня' : 'Today'}
        </Button>
        <Button variant="quiet" size="sm" class="normal-case tracking-normal" on:click={() => jumpToDay(shiftIsoDay(today, 1))}>
          {isRu ? 'Завтра' : 'Tomorrow'}
        </Button>
      </div>
    </div>

    {#if loading}
      <PageLoader label={isRu ? 'Загрузка календаря…' : 'Loading calendar…'} />
    {:else if loadFailed}
      <div class="flex flex-wrap items-center justify-between gap-3 rounded-ui border border-[var(--border-subtle)] p-4 text-sm text-[var(--red-text)]" role="alert">
        <span>{error}</span>
        <Button variant="secondary" size="sm" class="normal-case tracking-normal" on:click={() => void loadData()}>{$localizedText.cloud.retry}</Button>
      </div>
    {:else}
      {#if error}
        <p class="text-sm text-[var(--red-text)]" role="alert">{error}</p>
      {/if}
      <div in:fade class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div class="rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3 sm:p-4">
          <div class="mb-3 flex items-center justify-between">
            <span class="text-sm font-semibold text-[var(--text-primary)]">{monthTitle}</span>
            <div class="flex items-center gap-1">
              <IconButton bare tooltipText="" label={isRu ? 'Предыдущий месяц' : 'Previous month'} class="h-8 w-8 max-sm:h-11 max-sm:w-11 rounded-ui hover:bg-[var(--bg-secondary)]" on:click={() => shiftMonth(-1)}>
                <ChevronLeft size="16" strokeWidth="1.7" aria-hidden="true" />
              </IconButton>
              <IconButton bare tooltipText="" label={isRu ? 'Следующий месяц' : 'Next month'} class="h-8 w-8 max-sm:h-11 max-sm:w-11 rounded-ui hover:bg-[var(--bg-secondary)]" on:click={() => shiftMonth(1)}>
                <ChevronRight size="16" strokeWidth="1.7" aria-hidden="true" />
              </IconButton>
            </div>
          </div>

          <div class="grid grid-cols-7 gap-1 text-center text-[length:var(--text-whisper)] font-medium uppercase tracking-[0.12em] text-[var(--text-tertiary)]">
            {#each weekdays as dayName}
              <div class="py-1">{dayName}</div>
            {/each}
          </div>

          <div class="mt-1 grid grid-cols-7 gap-1">
            {#each cells as cell (cell.iso)}
              {@const entry = dayMap.get(cell.iso)}
              {@const isSelected = cell.iso === selectedDay}
              <button
                type="button"
                data-testid="calendar-day-{cell.iso}"
                aria-label={cell.iso}
                aria-pressed={isSelected}
                on:click={() => { selectedDay = cell.iso; }}
                on:dblclick={() => void openDailyNote(cell.iso)}
                class="flex min-h-12 flex-col items-center justify-between rounded-ui border p-1.5 text-xs transition max-sm:min-h-11 {isSelected ? 'border-[var(--text-primary)] bg-[color-mix(in_srgb,var(--bg-secondary)_75%,transparent)] font-semibold text-[var(--text-primary)]' : 'border-transparent hover:bg-[color-mix(in_srgb,var(--bg-secondary)_45%,transparent)]'} {cell.inMonth ? 'text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] opacity-55'}"
              >
                <span class="tabular-nums {cell.isToday ? 'inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--monos-cta)] text-[var(--monos-cta-ink)]' : ''}">{cell.day}</span>
                <span class="flex h-1.5 items-center gap-1" aria-hidden="true">
                  {#if entry?.dailyNote}
                    <span class="h-2 w-2 rounded-full bg-[var(--text-primary)]"></span>
                  {/if}
                  {#if entry?.dueItems?.length}
                    <span class="h-2 w-2 rounded-full {entry.hasOverdue ? 'bg-[var(--red)]' : 'bg-[var(--yellow)]'}"></span>
                  {/if}
                </span>
              </button>
            {/each}
          </div>
        </div>

        <aside class="space-y-4 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-4">
          <div class="space-y-1">
            <div class="text-[length:var(--text-whisper)] uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{selectedDay}</div>
            <h2 class="text-sm font-semibold text-[var(--text-primary)]">{selectedLabel}</h2>
          </div>

          <Button
            variant="primary"
            size="sm"
            full
            disabled={openingDaily}
            loading={openingDaily}
            data-testid="calendar-open-daily"
            class="monos-cta normal-case tracking-normal"
            on:click={() => void openDailyNote(selectedDay)}
          >
            <Plus size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>
              {selectedEntry.dailyNote
                ? (isRu ? 'Открыть запись дня' : 'Open daily note')
                : (isRu ? 'Создать запись дня' : 'Create daily note')}
            </span>
          </Button>

          <div class="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <div class="text-xs font-medium text-[var(--text-secondary)]">
              {isRu ? 'Сроки и задачи' : 'Due items'} ({selectedEntry.dueItems.length})
            </div>
            {#if selectedEntry.dueItems.length === 0}
              <p class="text-xs text-[var(--text-tertiary)]">{isRu ? 'На этот день сроков нет' : 'Nothing due on this day'}</p>
            {:else}
              <ul class="space-y-1.5">
                {#each selectedEntry.dueItems as item (item.id)}
                  <li>
                    <button
                      type="button"
                      class="flex w-full items-center justify-between gap-2 rounded-ui border border-[var(--border-subtle)] px-2.5 py-2 text-left text-xs transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)]"
                      on:click={() => dispatch('openFull', { id: item.id, path: item.path, name: item.title })}
                    >
                      <span class="truncate text-[var(--text-primary)]">{item.title}</span>
                      {#if item.repeat}
                        <Repeat size="12" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                      {/if}
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        </aside>
      </div>
    {/if}
  </div>
</div>
