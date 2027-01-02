<script>
  import { scrollBehavior } from '../lib/motion.js';
  /**
   * The Help: how to use Monos, topic by topic, with a FAQ, in the interface language. Sections on the left,
   * the topics on the right; the search above finds a topic by any of its words and shows why it matched.
   */
  import { onMount, tick } from 'svelte';
  import { ChevronRight } from 'lucide-svelte';
  import { Button, Card, FilterChip, SearchField } from '@monos/ui';
  import { locale, localizedText } from '../lib/strings.js';
  import { helpSections } from '../lib/help-content.js';
  import { searchHelp } from '../lib/help-search.js';
  import { renderMarkdownPreview } from '../lib/preview-html.js';
  import { platformKeys } from '../lib/shortcut-label.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';

  let vaultMode = 'local';
  try {
    vaultMode = getVaultRuntime().mode;
  } catch {
    vaultMode = 'local';
  }

  let query = '';
  let searchField;
  let activeSection = '';
  let activeTopic = '';
  let scroller;
  let rootEl;
  let chipsEl;
  let chipsOverflow = false;
  let chipsAtEnd = false;
  // Wide: the topics scroll under a fixed header. A phone has no room for a fixed header: the page scrolls as one.
  const wide = () => typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)')?.matches;
  const container = () => (wide() ? scroller : rootEl);

  // The text is written with the Mac's symbols; the keys of this computer are shown.
  const forThisComputer = (list) => list.map((section) => ({
    ...section,
    title: platformKeys(section.title),
    summary: section.summary ? platformKeys(section.summary) : section.summary,
    items: section.items.map((item) => ({ ...item, title: platformKeys(item.title), body: platformKeys(item.body) })),
  }));
  $: sections = forThisComputer(helpSections($locale, vaultMode));
  $: results = searchHelp(sections, query);
  $: if (!activeSection && sections.length) activeSection = sections[0].id;

  // The chip of the section in view is kept in sight inside the strip (a phone; the strip is hidden when wide).
  function keepChipInView() {
    Promise.resolve().then(() => {
      const chip = chipsEl?.querySelector('[aria-current="true"]');
      if (!chip || chipsEl.scrollWidth <= chipsEl.clientWidth) return;
      const left = chip.offsetLeft - 16;
      const right = chip.offsetLeft + chip.offsetWidth + 16;
      if (left < chipsEl.scrollLeft) chipsEl.scrollLeft = left;
      else if (right > chipsEl.scrollLeft + chipsEl.clientWidth) chipsEl.scrollLeft = right - chipsEl.clientWidth;
    });
  }

  function updateChipsOverflow() {
    if (!chipsEl) return;
    chipsOverflow = chipsEl.scrollWidth > chipsEl.clientWidth + 4;
    chipsAtEnd = chipsEl.scrollLeft + chipsEl.clientWidth >= chipsEl.scrollWidth - 4;
  }

  function scrollChips() {
    chipsEl?.scrollBy({ left: chipsEl.clientWidth * 0.7, behavior: scrollBehavior() });
  }

  onMount(() => {
    const update = () => updateChipsOverflow();
    update();
    if (typeof ResizeObserver === 'undefined' || !chipsEl) return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(chipsEl);
    return () => observer.disconnect();
  });

  onMount(() => {
    const topic = new URLSearchParams(window.location.search).get('topic');
    if (topic) {
      const [sectionId, itemId] = topic.split('/');
      if (helpSections($locale, vaultMode).some((section) => section.id === sectionId)) {
        go(sectionId, itemId);
        return;
      }
    }
    if (wide()) searchField?.focus();
  });

  // "/" focuses the search from anywhere in the Help; Esc in the search clears it.
  function helpKeys(event) {
    if (event.key === 'Escape' && query) { query = ''; return; }
    if (event.key === '/' && wide() && !event.metaKey && !event.ctrlKey && !event.target?.closest?.('input, textarea, select, [contenteditable]')) {
      event.preventDefault();
      searchField?.focus();
    }
  }

  function toTop() {
    container()?.scrollTo({ top: 0, behavior: scrollBehavior() });
    activeTopic = '';
  }

  // A topic has an address (`/help?topic=sync/auto`): a link, a reload or the browser's back lands on it.
  function rememberTopic(sectionId, itemId) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('topic', itemId ? `${sectionId}/${itemId}` : sectionId);
      window.history.replaceState(window.history.state, '', url);
    } catch {
      // No address to keep: the page still works.
    }
  }

  async function go(sectionId, itemId) {
    query = '';
    activeSection = sectionId;
    activeTopic = itemId || '';
    keepChipInView();
    rememberTopic(sectionId, itemId);
    await tick();
    const target = document.getElementById(itemId ? `help-${sectionId}-${itemId}` : `help-${sectionId}`);
    target?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    if (itemId) {
      target?.classList.add('help-flash');
      setTimeout(() => target?.classList.remove('help-flash'), 1400);
    }
  }

  // The section in view is marked in the list on the left.
  // One pass per frame: trackSection measures every section and topic, and scroll fires far more often.
  let trackRaf = 0;
  function scheduleTrackSection() {
    if (trackRaf) return;
    trackRaf = requestAnimationFrame(() => { trackRaf = 0; trackSection(); });
  }
  function trackSection() {
    const box = container();
    if (query || !box) return;
    const top = box.getBoundingClientRect().top + (wide() ? 80 : 130);
    for (const section of [...sections].reverse()) {
      const element = document.getElementById(`help-${section.id}`);
      if (element && element.getBoundingClientRect().top <= top) {
        activeSection = section.id;
        // The topic in view inside it, for the list of topics under the section.
        let current = '';
        for (const item of section.items) {
          const topic = document.getElementById(`help-${section.id}-${item.id}`);
          if (topic && topic.getBoundingClientRect().top <= top) current = item.id;
        }
        activeTopic = current;
        keepChipInView();
        return;
      }
    }
    activeSection = sections[0]?.id || '';
  }

  function highlight(text) {
    const words = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
    const escape = (value) => value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    if (!words.length) return escape(text);
    // Matches are found in the raw text and each segment escaped on its own: replacing pass after pass
    // over already-marked html matched inside entities and inside the <mark> tags themselves.
    const pattern = words
      .slice()
      .sort((a, b) => b.length - a.length)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/е/g, '[её]').replace(/ё/g, '[её]'))
      .join('|');
    const re = new RegExp(`(${pattern})`, 'gi');
    let html = '';
    let last = 0;
    let match;
    while ((match = re.exec(text))) {
      html += escape(text.slice(last, match.index));
      html += `<mark>${escape(match[0])}</mark>`;
      last = match.index + match[0].length;
      if (!match[0].length) re.lastIndex += 1;
    }
    return html + escape(text.slice(last));
  }
</script>

<svelte:window on:keydown={helpKeys} />

<div class="safe-bottom-scroll h-full overflow-y-auto md:flex md:min-h-0 md:flex-col md:overflow-hidden" data-testid="help-view" bind:this={rootEl} on:scroll={scheduleTrackSection}>
  <div class="border-b border-[var(--border-subtle)] px-4 pb-4 pt-4 sm:pt-6 md:shrink-0 lg:px-12 lg:pt-8">
    <div class="mx-auto max-w-5xl">
      <h1 class="font-serif text-3xl tracking-tight">{$localizedText.help.title}</h1>
      <p class="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">{$localizedText.help.subtitle}</p>
      <SearchField class="mt-6 monos-search-field" bind:value={query} bind:inputEl={searchField} data-testid="help-search" placeholder={$localizedText.help.searchPlaceholder} label={$localizedText.help.searchPlaceholder} clearLabel={$localizedText.header.closeSearch} />
    </div>
  </div>

  <!-- On a phone the sections sit in one scrolling row under the search: there is no side list there. The arrow says
       that the row continues, because a clipped last chip alone read as a broken tab strip. -->
  <div class="sticky top-0 z-10 md:hidden">
    <nav class="relative flex gap-2 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-2 {chipsOverflow ? 'pr-16' : ''}" bind:this={chipsEl} aria-label={$localizedText.help.sections} data-testid="help-chips" on:scroll={updateChipsOverflow}>
      {#each sections as section (section.id)}
        <FilterChip
          active={activeSection === section.id && !query}
          data-testid="help-chip"
          aria-current={activeSection === section.id && !query ? 'true' : undefined}
          on:click={() => go(section.id)}
          class="min-h-10 shrink-0 whitespace-nowrap {activeSection === section.id && !query ? 'ui-selected' : ''}"
        >{section.title}</FilterChip>
      {/each}
    </nav>
    {#if chipsOverflow}
      <button
        type="button"
        data-testid="help-chips-next"
        aria-label={$localizedText.help.nextSections}
        title={$localizedText.help.nextSections}
        disabled={chipsAtEnd}
        on:click={scrollChips}
        class="absolute right-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] disabled:opacity-30"
      >
        <ChevronRight size="16" strokeWidth="1.7" aria-hidden="true" />
      </button>
    {/if}
  </div>

  <div class="safe-bottom-scroll px-4 py-6 md:min-h-0 md:flex-1 md:overflow-y-auto lg:px-12" bind:this={scroller} on:scroll={scheduleTrackSection}>
    <div class="mx-auto flex max-w-5xl gap-8">
      <!-- Sections, in view while reading; hidden on a phone, where the search does the finding. -->
      <nav class="sticky top-6 hidden max-h-[calc(100vh-14rem)] w-56 shrink-0 self-start overflow-y-auto md:block" aria-label={$localizedText.help.sections}>
        <ul class="space-y-0.5">
          {#each sections as section (section.id)}
            <li>
              <Button
                variant="text"
                size="sm"
                data-testid="help-section"
                aria-current={activeSection === section.id && !query ? 'true' : undefined}
                on:click={() => go(section.id)}
                class="w-full justify-start normal-case {activeSection === section.id && !query ? 'ui-selected' : ''}"
              >{section.title}</Button>
              {#if activeSection === section.id && !query}
                <ul class="mb-2 ml-2 mt-0.5 space-y-0.5 border-l border-[var(--border-subtle)] pl-2" data-testid="help-topics">
                  {#each section.items as item (item.id)}
                    <li>
                      <Button
                        variant="text"
                        size="sm"
                        data-testid="help-topic"
                        aria-current={activeTopic === item.id ? 'true' : undefined}
                        on:click={() => go(section.id, item.id)}
                        class="w-full justify-start truncate normal-case {activeTopic === item.id ? 'ui-selected font-bold' : ''}"
                        title={item.title}
                      >{item.title}</Button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </li>
          {/each}
        </ul>
      </nav>

      <div class="min-w-0 flex-1">
        {#if query.trim()}
          <p class="mb-4 text-xs text-[var(--text-tertiary)]" role="status">{$localizedText.help.found(results.length)}</p>
          {#if results.length === 0}
            <p class="text-sm text-[var(--text-secondary)]">{$localizedText.help.nothing}</p>
          {:else}
            <ul class="space-y-2" data-testid="help-results">
              {#each results as result (`${result.sectionId}/${result.itemId}`)}
                <li>
                  <Card as="button" type="button" interactive padding="none" class="w-full flex flex-col items-start justify-start gap-0 p-4 text-left normal-case" on:click={() => go(result.sectionId, result.itemId)}>
                    <span class="block text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{result.sectionTitle}</span>
                    <span class="mt-0.5 block text-sm font-bold text-[var(--text-primary)]">{@html highlight(result.title)}</span>
                    <span class="mt-1 block text-xs leading-relaxed text-[var(--text-secondary)]">{@html highlight(result.excerpt)}</span>
                  </Card>
                </li>
              {/each}
            </ul>
          {/if}
        {:else}
          {#each sections as section (section.id)}
            <section id="help-{section.id}" class="mb-8 scroll-mt-20 md:scroll-mt-6">
              <h2 class="font-serif text-2xl tracking-tight">{section.title}</h2>
              {#if section.summary}<p class="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">{section.summary}</p>{/if}
              <div class="mt-6 space-y-6">
                {#each section.items as item (item.id)}
                  <article id="help-{section.id}-{item.id}" class="help-item scroll-mt-20 md:scroll-mt-6 rounded-ui">
                    <h3 class="text-lg font-bold text-[var(--text-primary)]">{item.title}</h3>
                    <!-- The same measure as the note: one text read at three widths (95 characters in Help, 85 in a note,
                         62 in quiet mode) made a reader relearn the line on every screen. -->
                    <div class="help-body mt-1.5 max-w-[var(--content-width,46rem)]" class:help-keys={item.id === 'shortcuts'}>{@html renderMarkdownPreview(item.body)}</div>
                  </article>
                {/each}
              </div>
              <div class="mt-6 flex max-w-[var(--content-width,46rem)] justify-end">
                <Button variant="text" size="sm" data-testid="help-top" on:click={toTop}>{$localizedText.help.top}</Button>
              </div>
            </section>
          {/each}
        {/if}
      </div>
    </div>
  </div>
</div>

<style>
  /* The letter is the note's letter (`--editor-font-size`), because the measure is the note's measure: at 14px inside
     46rem a line held about a hundred characters, and three readers of a review said the text now runs as wide as
     before, only smaller. */
  .help-body :global(p) { margin: 0 0 var(--ui-space-input); font-size: var(--editor-font-size, 1rem); line-height: 1.7; color: var(--text-secondary); }
  .help-body :global(ul),
  .help-body :global(ol) { margin: 0 0 var(--ui-space-input); padding-left: 1.5rem; font-size: var(--editor-font-size, 1rem); line-height: 1.7; color: var(--text-secondary); }
  .help-body :global(ul) { list-style: disc; }
  .help-body :global(ol) { list-style: decimal; }
  .help-body :global(strong) { color: var(--text-primary); }
  .help-body :global(code) { background: var(--bg-secondary); padding: var(--ui-space-hair) var(--ui-space-field); border-radius: var(--radius); font-size: 0.85em; color: var(--text-primary); }
  .help-body :global(table) { margin: 0 0 var(--ui-space-input); border-collapse: collapse; font-size: 0.8125rem; }
  @media (max-width: 1023px) { .help-body :global(table) { display: block; overflow-x: auto; max-width: 100%; } }
  .help-body :global(th),
  .help-body :global(td) { border: 1px solid var(--border-subtle); padding: var(--ui-space-tight) var(--ui-space-input); text-align: left; color: var(--text-secondary); }
  .help-body :global(th) { color: var(--text-primary); background: var(--bg-secondary); }
  /* The Keys column reads as keys. */
  .help-keys :global(td:first-child code) { display: inline-block; margin: var(--ui-space-hair) var(--ui-space-hair) var(--ui-space-hair) 0; padding: var(--ui-space-hair) var(--ui-space-field); border: 1px solid var(--border-subtle); border-bottom-width: 2px; border-radius: var(--radius); background: var(--bg-secondary); font-size: 0.95em; line-height: 1.35; white-space: nowrap; }
  .help-keys :global(td:first-child) { white-space: normal; }
  .help-keys :global(table) { width: 100%; max-width: 40rem; margin-bottom: var(--ui-space-comfortable); }
  @media (min-width: 640px) { .help-keys :global(th:first-child) { width: 13rem; } }
  .help-keys :global(p) { margin: var(--ui-space-comfortable) 0 var(--ui-space-field); color: var(--text-primary); }
  :global(.help-item) { transition: background-color var(--motion-surface); }
  :global(.help-item.help-flash) { background: color-mix(in srgb, var(--yellow) 18%, transparent); }
  :global([data-testid="help-results"] mark),
  :global([data-testid="help-view"] mark) { background: color-mix(in srgb, var(--yellow) 35%, transparent); color: inherit; border-radius: var(--radius); }
</style>
