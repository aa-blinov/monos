<script>
  import { createEventDispatcher } from 'svelte';
  import { Card, FieldControl, SegmentedControl, SelectField } from '@monos/ui';

  export let localeValue = 'ru';
  export let localeOptions = [];
  export let localeLabel = '';
  export let localeId = 'interface-language';
  export let localeTestid = '';

  export let modeValue = 'system';
  export let modeOptions = [];
  export let modeLabel = '';
  export let modeSize = 'md';
  export let modeClass = '';

  export let themes = {};
  export let themeNames = {};
  export let activeThemeKey = '';
  export let colorThemeLabel = '';
  export let gridClass = 'sm:grid-cols-6';
  export let themeTestidPrefix = '';
  export let cloudStyle = false;

  const dispatch = createEventDispatcher();

  function handleLocaleChange(event) {
    const src = event?.detail && typeof event.detail === 'object' ? event.detail : event;
    const next = src?.currentTarget?.value
      ?? src?.target?.value
      ?? (typeof event?.detail === 'string' ? event.detail : localeValue);
    dispatch('localeChange', next);
  }

  function handleModeChange(event) {
    const next = typeof event?.detail === 'string' ? event.detail : event?.detail?.value;
    dispatch('modeChange', next || modeValue);
  }
</script>

{#if cloudStyle}
  <SelectField
    id={localeId}
    variant="boxed"
    label={localeLabel}
    options={localeOptions}
    value={localeValue}
    on:change={handleLocaleChange}
    data-testid={localeTestid || undefined}
    class="sm:max-w-xs"
  />
{:else}
  <div>
    <label for={localeId} class="block text-xs text-[var(--text-secondary)] mb-1.5">{localeLabel}</label>
    <FieldControl
      as="select"
      id={localeId}
      value={localeValue}
      on:change={handleLocaleChange}
      options={localeOptions}
      class="appearance-none cursor-pointer select-chevron sm:max-w-xs"
    />
  </div>
{/if}

<div class={cloudStyle ? 'space-y-2' : ''}>
  {#if cloudStyle}
    <span class="block text-xs font-medium text-ink-soft">{modeLabel}</span>
  {:else}
    <div class="mb-2 block text-xs text-[var(--text-secondary)]">{modeLabel}</div>
  {/if}
  <SegmentedControl
    label={modeLabel}
    full
    value={modeValue}
    options={modeOptions}
    size={modeSize}
    class={modeClass}
    on:change={handleModeChange}
  />
</div>

<div class={cloudStyle ? 'space-y-2' : ''}>
  {#if cloudStyle}
    <span class="block text-xs font-medium text-ink-soft">{colorThemeLabel}</span>
  {:else}
    <div class="mb-2 block text-xs text-[var(--text-secondary)]">{colorThemeLabel}</div>
  {/if}
  <div class="grid gap-2 sm:gap-3 {gridClass}">
    {#each Object.entries(themes) as [key, t]}
      <Card
        as="button"
        type="button"
        interactive
        selected={activeThemeKey === key}
        padding="none"
        aria-pressed={activeThemeKey === key}
        data-testid={themeTestidPrefix ? `${themeTestidPrefix}${key}` : undefined}
        class="p-1.5 text-left"
        on:click={() => dispatch('themeSelect', key)}
      >
        <span class="flex h-12 overflow-hidden rounded-ui border border-[var(--monos-hairline)]" aria-hidden="true">
          {#each [t.light, t.dark] as palette}
            <span class="flex flex-1 items-end justify-between gap-1 px-2 pb-1.5" style="background: {palette['--bg-primary']}; color: {palette['--text-primary']};">
              <span class="text-sm font-bold leading-none">Aa</span>
              <span class="mb-0.5 h-1 w-3 rounded-ui" style="background: {palette['--blue'] || palette['--yellow'] || palette['--text-secondary']};"></span>
            </span>
          {/each}
        </span>
        <span class="mt-1.5 block truncate px-0.5 text-xs {activeThemeKey === key ? (cloudStyle ? 'font-bold text-ink' : 'font-bold text-[var(--text-primary)]') : (cloudStyle ? 'text-ink-soft' : 'text-[var(--text-secondary)]')}">{themeNames?.[key] || t.name}</span>
      </Card>
    {/each}
  </div>
</div>
