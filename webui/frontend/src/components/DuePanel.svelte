<script>
  import { panelSide, pop } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl, IconButton } from '@monos/ui';
  import { CalendarDays, X } from 'lucide-svelte';
  import { locale, localizedText } from '../lib/strings.js';
  import { combineDueValue, splitDueValue } from '../lib/due-input.js';

  /** The due text as typed, two-way: the editor commits it on blur/Enter. */
  export let value = '';
  /** The text field's element, wired by the editor (focus/blur/commit live there). */
  export let inputEl = null;
  export let invalid = false;
  /** Stored ISO date ('' when none), for the quick-day pressed states. */
  export let date = '';
  /** Recurrence rule ('daily' | 'weekdays' | 'weekly' | 'biweekly' | 'monthly' | 'yearly' | ''). */
  export let repeat = '';
  /** 'overdue' | 'today' | 'tomorrow' | ... as computed by the editor, colours the label chip. */
  export let status = 'none';
  /** The human due label ("today", "in 3 days") shown beside the field. */
  export let label = '';
  export let panelClass = '';
  export let labelClass = '';
  /** The footer's focus-first-control action, passed in so every property panel focuses the same way. */
  export let focusAction;

  const dispatch = createEventDispatcher();

  // A due date is usually today, tomorrow or a week out: one click instead of typing a date.
  // The calendar is the system's own date picker; the text field stays for any other date.
  const DUE_QUICK_DAYS = [0, 1, 7];
  let dateInputEl;
  let timeOpen = false;
  function isoDayFromToday(days) {
    const day = new Date();
    day.setDate(day.getDate() + days);
    const pad = (part) => String(part).padStart(2, '0');
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  }
  function openCalendar() {
    if (!dateInputEl) return;
    try {
      dateInputEl.showPicker();
    } catch {
      dateInputEl.focus();
      dateInputEl.click();
    }
  }
  $: parsedDue = splitDueValue(date);
  function pickDate(nextDate) {
    dispatch('pick', combineDueValue(nextDate, parsedDue.time));
  }
  function pickTime(nextTime) {
    const baseDate = parsedDue.date || isoDayFromToday(0);
    dispatch('pick', combineDueValue(baseDate, nextTime));
  }
  const REPEAT_OPTIONS = [
    { value: '', ru: 'Нет', en: 'None' },
    { value: 'daily', ru: 'Каждый день', en: 'Daily' },
    { value: 'weekdays', ru: 'По будням', en: 'Weekdays' },
    { value: 'weekly', ru: 'Раз в неделю', en: 'Weekly' },
    { value: 'biweekly', ru: 'Раз в 2 нед.', en: 'Biweekly' },
    { value: 'monthly', ru: 'Раз в месяц', en: 'Monthly' },
    { value: 'yearly', ru: 'Раз в год', en: 'Yearly' },
  ];
</script>

<div in:pop={{ side: panelSide(panelClass) }} out:pop={{ side: panelSide(panelClass) }} use:focusAction role="dialog" aria-label={$localizedText.editor.propertyDue} data-testid="property-panel" data-panel="due" class="{panelClass} sm:left-auto sm:right-0">
  <p class={labelClass}>{$localizedText.editor.propertyDue}</p>
  <div class="flex items-center gap-2">
    <div class="relative flex min-w-0 flex-1 items-center">
      <FieldControl
        variant="boxed"
        size="sm"
        type="text"
        inputmode="numeric"
        data-testid="property-due"
        aria-label={$localizedText.editor.propertyDue}
        aria-invalid={invalid}
        placeholder={$localizedText.editor.dueFormat}
        bind:value
        bind:inputEl
        class="w-full pr-8 text-xs max-sm:pr-12 {invalid ? '!border-[var(--red)] text-[var(--red-text)]' : ''}"
      />
      {#if value}
        <IconButton
          bare
          tooltipText=""
          data-testid="clear-due"
          label={$localizedText.editor.dueClear}
          class="absolute right-1 h-6 w-6 text-[var(--text-secondary)] hover:text-[var(--text-primary)] max-sm:h-11 max-sm:w-11"
          on:click={() => { timeOpen = false; dispatch('clear'); }}
        >
          <X size="12" strokeWidth="1.7" aria-hidden="true" />
        </IconButton>
      {/if}
    </div>
    {#if date}
      <span
        data-testid="due-label"
        data-status={status}
        class="shrink-0 whitespace-nowrap rounded-ui px-2 py-0.5 text-xs font-medium normal-case tracking-normal {status === 'overdue' ? 'bg-[color-mix(in_srgb,var(--red)_14%,transparent)] text-[var(--red-text)]' : status === 'today' ? 'bg-[color-mix(in_srgb,var(--yellow)_18%,transparent)] text-[var(--yellow-text)]' : 'bg-[color-mix(in_srgb,var(--bg-secondary)_75%,transparent)] text-[var(--text-secondary)]'}"
      >
        {label}
      </span>
    {/if}
  </div>
  <!-- Two by two: in a row the popover's width left "Через неделю" alone on a line. -->
  <div class="mt-2 grid grid-cols-2 gap-1.5">
    {#each DUE_QUICK_DAYS as days}
      <Button
        type="button"
        data-testid="due-quick"
        aria-pressed={parsedDue.date === isoDayFromToday(days)}
        variant={parsedDue.date === isoDayFromToday(days) ? 'secondary' : 'quiet'}
        size="sm"
        class="h-7 max-sm:min-h-11 w-full justify-start px-2 text-xs font-medium normal-case tracking-normal {parsedDue.date === isoDayFromToday(days) ? 'ui-selected' : ''}"
        on:click={() => pickDate(isoDayFromToday(days))}
      >{$localizedText.editor.dueQuick[days]}</Button>
    {/each}
    <span class="relative block">
      <Button
        type="button"
        data-testid="due-calendar"
        variant="quiet"
        size="sm"
        class="h-7 max-sm:min-h-11 w-full justify-start px-2 text-xs font-medium normal-case tracking-normal"
        on:click={openCalendar}
      ><CalendarDays size="14" strokeWidth="1.7" aria-hidden="true" />{$localizedText.editor.dueCalendar}</Button>
      <FieldControl
        bare
        type="date"
        bind:inputEl={dateInputEl}
        value={parsedDue.date || ''}
        tabindex="-1"
        aria-label={$localizedText.editor.dueCalendar}
        class="pointer-events-none absolute inset-0 h-full w-full opacity-0"
        on:change={(event) => pickDate((event.detail ?? event).target.value)}
      />
    </span>
  </div>
  {#if date || timeOpen}
    <div class="mt-2 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
      <span class="text-xs text-[var(--text-tertiary)]">{$locale === 'ru' ? 'Время' : 'Time'}</span>
      <input
        type="time"
        data-testid="due-time"
        value={parsedDue.time}
        aria-label={$locale === 'ru' ? 'Время напоминания' : 'Reminder time'}
        class="h-7 w-28 rounded-ui border border-[var(--border-subtle)] bg-transparent px-2 text-xs text-[var(--text-primary)] outline-none max-sm:h-11"
        on:change={(event) => pickTime(event.currentTarget.value)}
      />
    </div>
    <div class="mt-2 flex items-center justify-between gap-2">
      <span class="text-xs text-[var(--text-tertiary)]">{$locale === 'ru' ? 'Повтор' : 'Repeat'}</span>
      <select
        data-testid="due-repeat"
        value={repeat || ''}
        aria-label={$locale === 'ru' ? 'Повторение срока' : 'Repeat rule'}
        class="h-7 w-32 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs text-[var(--text-primary)] outline-none max-sm:h-11"
        on:change={(event) => dispatch('repeat', event.currentTarget.value)}
      >
        {#each REPEAT_OPTIONS as opt (opt.value)}
          <option value={opt.value}>{$locale === 'ru' ? opt.ru : opt.en}</option>
        {/each}
      </select>
    </div>
  {:else}
    <div class="mt-1.5 flex justify-end border-t border-[var(--border-subtle)] pt-1.5">
      <Button
        type="button"
        variant="quiet"
        size="sm"
        class="h-7 max-sm:min-h-11 px-1 text-xs font-medium normal-case tracking-normal"
        on:click={() => { timeOpen = true; }}
      >{$locale === 'ru' ? '+ Время' : '+ Time'}</Button>
    </div>
  {/if}
  {#if invalid}
    <p role="alert" class="mt-2 text-[length:var(--text-whisper-lg)] text-[var(--red-text)]">{$localizedText.editor.dueInvalid}</p>
  {/if}
</div>
