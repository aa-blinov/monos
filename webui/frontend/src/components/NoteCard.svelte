<script>
  import { createEventDispatcher } from 'svelte';
  import { Pin } from 'lucide-svelte';
  import { Card as KitCard } from '@monos/ui';
  import { highlightExcerpt, searchSnippet } from '../lib/search.js';
  import { cardExcerpt, trimCardExcerpt } from '../lib/card-excerpt.js';
  import { relativeDay } from '../lib/date-format.js';
  import { noteKey } from '../lib/dashboard.js';
  import { displayFolderName, locale, localizedText } from '../lib/strings.js';
  import { longPress } from '../lib/mobile-gestures.js';

  export let note;
  export let query = '';
  export let highlight = false;
  export let compact = false;
  export let draggable = true;
  export let selectable = false;
  export let selected = false;

  const dispatch = createEventDispatcher();

  function visiblePath(path) {
    const cleanPath = String(path || '').replace(/^notes\/?/, '');
    const parts = cleanPath.split('/').filter(Boolean);
    if (parts.length <= 1) return '';
    return parts.slice(0, -1).join('/');
  }

  function excerptText(value, title = '') {
    return cardExcerpt(value, 240, title);
  }

  function dateLocale(currentLocale = 'en') {
    if (currentLocale === 'ru') return 'ru-RU';
    if (currentLocale === 'en') return 'en-US';
    return currentLocale || 'en-US';
  }

  function cardDateTime(value) {
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined;
  }

  function cardDateTitle(value, currentLocale = 'en') {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(dateLocale(currentLocale), {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }

  function handleContextMenu(event) {
    event.preventDefault();
    // The Menu key and Shift+F10 raise the same event as a right click, but with no mouse button down (a ⌃-click on
    // a Mac has its button down). The menu opens at the card then, and takes the keyboard.
    const byKeyboard = event.buttons === 0 && !event.ctrlKey;
    const opener = event.currentTarget;
    const rect = byKeyboard ? opener?.getBoundingClientRect?.() : null;
    dispatch('context', {
      note,
      x: rect ? rect.left + Math.min(32, rect.width / 2) : event.clientX,
      y: rect ? rect.top + Math.min(32, rect.height / 2) : event.clientY,
      byKeyboard,
      opener,
    });
  }

  function handleLongPress({ x, y, target }) {
    dispatch('context', { note, x, y, byKeyboard: false, opener: target });
  }

  // The list says it (`conflict`), the sync's own list says it, and an excerpt that still carries the markers says it:
  // raw `<<<<<<<` lines are never shown as the note's text. The stores key by the
  // note identity (the ref id; in Local that is the path itself).
  $: inConflict = note?.conflict === true;
  $: hasCustomColor = Boolean(note?.color);
  $: accent = note?.color || 'var(--border-subtle)';
  $: tags = Array.isArray(note?.tags) ? note.tags : [];
  $: compactTags = tags.slice(0, 2);
  $: visibleTags = compact ? compactTags : tags.slice(0, 3);
  $: hiddenTagCount = Math.max(0, tags.length - visibleTags.length);
  $: excerpt = excerptText(note?.excerpt, note?.name);
  $: visibleExcerpt = highlight && query
    ? searchSnippet(excerpt, query, compact ? 56 : 180)
    : trimCardExcerpt(excerpt, compact ? 68 : 104);
  $: pathLabel = (visiblePath(note?.path) || '').replace(/^[^/]+/, (top) => displayFolderName(top, $localizedText));
  $: visibleName = String(note?.name || '');
  // A search that matched far into a long title shows the part of the title around the match: cut at the end,
  // the card would highlight nothing and the person would not see why it was found.
  $: titleLimit = compact ? 40 : 28;
  // Only when the match is past what the title shows: a title that starts with the match stays whole, with its full name.
  $: matchAt = highlight && query ? visibleName.toLowerCase().indexOf(query.trim().toLowerCase().split(/\s+/)[0] || '\u0000') : -1;
  $: shownName = matchAt > titleLimit - 8 ? searchSnippet(visibleName, query, titleLimit) : visibleName;
  $: cardDateValue = note?.modified || note?.lastOpened;
  $: cardDatePrefix = note?.modified ? $localizedText.app.board.modified : $localizedText.app.board.opened;
  // The card shows the day; the tooltip says what the date is and gives the exact moment.
  $: openedDate = relativeDay(cardDateValue, $locale, { today: $localizedText.app.board.today, yesterday: $localizedText.app.board.yesterday });
  $: openedDateTime = cardDateTime(cardDateValue);
  $: openedDateTitle = cardDateValue ? `${cardDatePrefix} ${cardDateTitle(cardDateValue, $locale)}` : '';
  $: cardStyle = hasCustomColor
    ? `--note-accent: ${accent}; --note-tint: color-mix(in srgb, ${accent} 11%, transparent); --note-glow: color-mix(in srgb, ${accent} 16%, transparent);`
    : `--note-accent: ${accent};`;
  $: cardClass = compact
    ? `note-card group relative flex h-48 w-full flex-col overflow-hidden rounded-ui border ${selected ? 'border-[var(--monos-cta)] ring-2 ring-[var(--monos-cta)]' : 'border-[var(--monos-card-border)]'} bg-[var(--monos-card-bg)] px-3 py-3 text-left [box-shadow:var(--monos-card-shadow)] transition active:scale-[0.98] motion-reduce:active:scale-100`
    : `note-card group relative flex h-52 w-full flex-col overflow-hidden rounded-ui border ${selected ? 'border-[var(--monos-cta)] ring-2 ring-[var(--monos-cta)]' : 'border-[var(--monos-card-border)]'} bg-[var(--monos-card-bg)] px-4 py-4 text-left [box-shadow:var(--monos-card-shadow)] transition active:scale-[0.98] motion-reduce:active:scale-100 sm:hover:-translate-y-0.5 sm:motion-reduce:hover:translate-y-0 sm:hover:shadow-overlay`;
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
  class={cardClass}
  style={cardStyle}
  {draggable}
  on:click={(event) => {
    if (selectable || event.shiftKey || event.metaKey || event.ctrlKey) {
      if (selectable || event.shiftKey) {
        dispatch('toggleSelect', { note, event });
        return;
      }
    }
    dispatch('open', note);
  }}
  on:contextmenu={handleContextMenu}
  on:dragstart={(event) => dispatch('dragStart', { note, event })}
  on:dragover={(event) => { event.preventDefault(); dispatch('dragOver', { note, event }); }}
  on:drop={(event) => dispatch('drop', { note, event })}
>
  {#if selectable}
    <span
      data-testid="card-select-check"
      aria-hidden="true"
      class="absolute right-2 top-2 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full border text-xs font-bold {selected ? 'border-[var(--monos-cta)] bg-[var(--monos-cta)] text-[var(--monos-cta-ink)]' : 'border-[var(--border-subtle)] bg-[var(--bg-primary)] text-transparent'}"
    >✓</span>
  {/if}
  {#if hasCustomColor}
    <span class="pointer-events-none absolute inset-0 bg-[var(--note-tint)] opacity-75 transition group-hover:opacity-100"></span>
    <span class="pointer-events-none absolute inset-0" style="background: radial-gradient(circle at 100% 0%, var(--note-glow), transparent 62%);"></span>
  {/if}

  <!-- `line-clamp` sets its own display: a `block` beside it wins and the title runs to any length. -->
  <span class="relative shrink-0 font-serif line-clamp-2 {compact ? 'text-base' : 'text-lg sm:text-xl'} font-bold leading-tight tracking-tight break-words">
    {#if note?.pinned}
      <!-- Pinned notes lead the board; the pin says why this one is first. The word is sr-only text:
           an aria-label on a bare svg without a role is not announced. -->
      <span class="sr-only">{$localizedText.app.board.pinned}</span>
      <Pin class="mr-1.5 inline-block h-3.5 w-3.5 -translate-y-px align-baseline text-[var(--monos-cta)]" fill="currentColor" strokeWidth="1.7" aria-hidden="true" data-testid="card-pinned" />
    {/if}
    {#if highlight && query}
      {@html highlightExcerpt(shownName, query)}
    {:else}
      {visibleName}
    {/if}
  </span>
  {#if note?.matchKind === 'semantic'}
    <span data-testid="card-semantic-badge" class="relative mt-1 inline-flex w-fit shrink-0 items-center rounded-ui bg-[color-mix(in_srgb,var(--yellow)_16%,transparent)] px-1.5 py-0.5 text-[length:var(--text-whisper)] font-medium text-[var(--yellow-text)]">
      {$localizedText.searchResults.heading === 'Search results' ? 'Semantic match' : 'По смыслу'}
    </span>
  {:else if note?.matchKind === 'e2ee'}
    <span data-testid="card-e2ee-badge" class="relative mt-1 inline-flex w-fit shrink-0 items-center rounded-ui bg-[color-mix(in_srgb,var(--ui-accent)_14%,transparent)] px-1.5 py-0.5 text-[length:var(--text-whisper)] font-medium text-[var(--ui-accent-text)]">
      E2EE
    </span>
  {/if}
  {#if pathLabel}
    <!-- The folder in the words it has: nine cards of CAPS WITH TRACKING above the excerpt all shout at once, and a
         card is a dense list where the loudest thing should be the title. A status mark stays a mark. -->
    <span class="relative mt-1 block shrink-0 truncate text-[length:var(--text-whisper)] text-[var(--text-tertiary)] {compact ? '' : 'sm:text-[length:var(--text-whisper)]'}">
      {pathLabel}
    </span>
  {/if}

  <span class="relative mt-2 block shrink-0 font-note-body {compact ? 'compact-excerpt text-xs leading-relaxed' : 'desktop-excerpt text-sm leading-normal'} text-[var(--text-secondary)] break-anywhere">
    {#if inConflict}
      <span data-testid="card-conflict-excerpt"><span class="font-bold uppercase text-[var(--red-text)] tracking-[0.12em]">{$localizedText.app.board.conflict}</span> {$localizedText.app.board.conflictHint}</span>
    {:else if note?.locked === true}
      <span class="italic text-[var(--text-tertiary)]" data-testid="card-locked-excerpt">{$localizedText.lock.lockedTitle}</span>
    {:else if visibleExcerpt}
      {#if highlight && query}
        {@html highlightExcerpt(visibleExcerpt, query)}
      {:else}
        {visibleExcerpt}
      {/if}
    {:else}
      <span class="italic text-[var(--text-tertiary)]">{$localizedText.app.board.emptyNote}</span>
    {/if}
  </span>

  {#if compact}
    {#if visibleTags.length > 0 || openedDate}
      <span class="relative mt-auto flex w-full min-w-0 shrink-0 flex-col gap-1.5 pt-2" data-testid="card-compact-footer">
        {#if visibleTags.length > 0}
          <span class="flex max-w-full items-center gap-1.5 overflow-hidden" data-testid="card-compact-tags">
            {#each visibleTags as tag}
              <span class="min-w-0 truncate rounded-ui border border-transparent bg-[color-mix(in_srgb,var(--ui-accent)_10%,transparent)] px-2 py-0.5 text-[length:var(--text-whisper-lg)] font-medium leading-tight text-[var(--ui-accent-text)]">
                #{tag}
              </span>
            {/each}
            <!-- The rest are counted here too: a card that showed two of five tags said the note had two. -->
            {#if hiddenTagCount > 0}
              <span class="shrink-0 rounded-ui border border-transparent bg-[color-mix(in_srgb,var(--ui-accent)_10%,transparent)] px-2 py-0.5 text-[length:var(--text-whisper-lg)] font-medium leading-tight text-[var(--ui-accent-text)]">
                +{hiddenTagCount}
              </span>
            {/if}
          </span>
        {/if}
        {#if openedDate}
          <time
            class="ml-auto min-h-4 max-w-full shrink-0 truncate text-right text-[length:var(--text-whisper)] text-[var(--text-tertiary)]"
            datetime={openedDateTime}
            title={openedDateTitle}
          >
            {openedDate}
          </time>
        {/if}
      </span>
    {/if}
  {:else if !compact}
    {#if visibleTags.length > 0 || openedDate || inConflict}
      <span class="relative mt-auto flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-2 pt-2">
        {#if visibleTags.length > 0}
          <span class="flex max-h-6 max-w-full shrink-0 flex-wrap items-center gap-1.5 overflow-hidden">
            {#each visibleTags as tag}
              <span class="max-w-full truncate rounded-ui border border-transparent bg-[color-mix(in_srgb,var(--ui-accent)_10%,transparent)] px-2 py-0.5 text-[length:var(--text-whisper)] font-medium text-[var(--ui-accent-text)]">
                #{tag}
              </span>
            {/each}
            {#if hiddenTagCount > 0}
              <span class="shrink-0 rounded-ui border border-transparent bg-[color-mix(in_srgb,var(--ui-accent)_10%,transparent)] px-2 py-0.5 text-[length:var(--text-whisper)] font-medium text-[var(--ui-accent-text)]">
                +{hiddenTagCount}
              </span>
            {/if}
          </span>
        {/if}
        {#if inConflict}
          <!-- A note that changed on two devices says so on the board, not only once it is opened. -->
          <span class="shrink-0 text-[length:var(--text-whisper)] uppercase text-[var(--red-text)] tracking-[0.12em]" data-testid="card-conflict" title={$localizedText.app.board.conflictHint}>{$localizedText.app.board.conflict}</span>
        {/if}
        {#if openedDate}
          <time
            class="ml-auto min-h-4 max-w-full shrink-0 truncate text-right text-[length:var(--text-whisper)] text-[var(--text-tertiary)]"
            datetime={openedDateTime}
            title={openedDateTitle}
          >
            {openedDate}
          </time>
        {/if}
      </span>
    {/if}
  {/if}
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

  .break-anywhere {
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  .compact-excerpt {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }

  .desktop-excerpt {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    max-height: 4.5em;
    overflow: hidden;
  }
</style>
