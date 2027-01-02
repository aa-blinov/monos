<script>
  import { pop } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { ArrowUpRight, FilePlus } from 'lucide-svelte';
  import { shortcutLabel } from '../lib/shortcut-label.js';
  import { newNoteForWikiLink } from '../lib/wiki-links.js';
  import { localizedText } from '../lib/strings.js';

  /** The link under the caret: { target, status } — status.kind picks the bar's one action. */
  export let link;
  /** Where the bar stands inside the editor surface: { left, top }. */
  export let position = { left: 0, top: 0 };
  /** The bar root element, measured by the editor when placing the bar. */
  export let el = null;

  const dispatch = createEventDispatcher();
</script>

<div in:pop out:pop
  bind:this={el}
  class="absolute z-20 w-max min-w-60 sm:min-w-72 max-w-[min(28rem,calc(100%-1rem))] rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-1 text-left shadow-overlay"
  style="left: {position.left}px; top: {position.top}px"
  role="group"
  aria-label={$localizedText.richEditor.wikiLink.label}
  data-testid="wiki-link-bar"
>
  {#if link.status.kind === 'external'}
    <span role="presentation" on:mousedown|preventDefault>
    <Button variant="text" size="sm" class="w-full justify-start gap-2 normal-case max-sm:min-h-11" on:click={() => dispatch('external', link.status.href)}>
      <ArrowUpRight size="16" strokeWidth="1.7" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate text-left">{$localizedText.richEditor.wikiLink.openExternal}<span class="ml-2 text-[var(--text-tertiary)]">{link.status.href.replace(/^https?:\/\//, '')}</span></span>
      <kbd class="hidden shrink-0 font-sans text-[length:var(--text-whisper)] text-[var(--text-tertiary)] sm:inline">{shortcutLabel($localizedText.richEditor.wikiLink.shortcut)}</kbd>
    </Button>
    </span>
  {:else if link.status.kind === 'found'}
    <span role="presentation" on:mousedown|preventDefault>
    <Button variant="text" size="sm" class="w-full justify-start gap-2 normal-case max-sm:min-h-11" on:click={() => dispatch('open', link.status)}>
      <ArrowUpRight size="16" strokeWidth="1.7" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate text-left">{$localizedText.richEditor.wikiLink.open(link.status.name)}</span>
      <kbd class="hidden shrink-0 font-sans sm:inline text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{shortcutLabel($localizedText.richEditor.wikiLink.shortcut)}</kbd>
    </Button>
    </span>
  {:else if link.status.kind === 'missing'}
    <span role="presentation" on:mousedown|preventDefault>
    <Button variant="text" size="sm" class="w-full justify-start gap-2 normal-case max-sm:min-h-11" on:click={() => dispatch('create', link.target)}>
      <FilePlus size="16" strokeWidth="1.7" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate text-left">{$localizedText.richEditor.wikiLink.create(newNoteForWikiLink(link.target).title)}</span>
      <kbd class="hidden shrink-0 font-sans sm:inline text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{shortcutLabel($localizedText.richEditor.wikiLink.shortcut)}</kbd>
    </Button>
    </span>
  {:else}
    <p class="px-2.5 py-1.5 text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.richEditor.wikiLink.ambiguous}</p>
    {#each link.status.matches as match}
      <span role="presentation" on:mousedown|preventDefault>
      <Button variant="text" size="sm" class="w-full flex-col items-start justify-start gap-0 normal-case max-sm:min-h-11" on:click={() => dispatch('open', match)}>
        <span class="flex min-w-0 max-w-full flex-col items-start">
          <span class="max-w-full truncate text-sm">{match.name}</span>
          <span class="max-w-full truncate text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{match.path.startsWith('notes/') ? match.path.slice(6) : match.path}</span>
        </span>
      </Button>
    </span>
    {/each}
  {/if}
</div>
