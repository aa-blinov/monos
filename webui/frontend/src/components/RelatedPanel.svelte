<script>
  import { panelSide, pop } from '../lib/motion.js';
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { ArrowLeft, ArrowLeftRight, ArrowRight, Waypoints } from 'lucide-svelte';
  import { truncateLabel } from '../lib/local-graph.js';
  import { localizedText } from '../lib/strings.js';

  /** Linked notes with how each relates ('both' | 'out' | 'in'), as the editor computes them. */
  export let items = [];
  /** Wiki-link targets with no note behind them, shown as plain names. */
  export let missing = [];
  /** Laid-out local graph: nodes carry path/title/x/y/center, edges carry endpoints already positioned. */
  export let graph = { nodes: [], edges: [] };
  /** Notes that mention this one by title without linking: { path, title, phrase }. */
  export let mentions = [];
  export let mentionFailed = false;
  export let panelClass = '';
  export let labelClass = '';
  /** The footer's focus-first-control action, passed in so every property panel focuses the same way. */
  export let focusAction;

  const dispatch = createEventDispatcher();
  const relationText = (relation) => relation === 'both' ? $localizedText.editor.relationBoth : relation === 'out' ? $localizedText.editor.relationOut : $localizedText.editor.relationIn;
</script>

<div in:pop={{ side: panelSide(panelClass) }} out:pop={{ side: panelSide(panelClass) }} use:focusAction role="dialog" aria-label={$localizedText.editor.localNavigation} data-testid="property-panel" data-panel="related" class="{panelClass} max-h-[70vh] overflow-y-auto">
  <p class={labelClass}>{$localizedText.editor.localNavigation}</p>
  <ul class="-mx-1 max-h-64 overflow-y-auto">
    {#each items as item (item.path)}
      <li>
        <Button
          variant="text"
          size="sm"
          aria-label={`${item.name}, ${relationText(item.relation)}`}
          title={item.path}
          data-testid="related-row"
          data-relation={item.relation}
          class="w-full justify-between normal-case"
          on:click={() => dispatch('open', { path: item.path, name: item.name })}
        >
          <span class="min-w-0 truncate font-medium text-[var(--text-primary)]">{item.name}</span>
          <span class="inline-flex shrink-0 items-center gap-1.5 text-[length:var(--text-whisper-lg)] text-[var(--text-tertiary)]">
            {#if item.relation === 'both'}<ArrowLeftRight size="12" strokeWidth="1.7" aria-hidden="true" />
            {:else if item.relation === 'out'}<ArrowRight size="12" strokeWidth="1.7" aria-hidden="true" />
            {:else}<ArrowLeft size="12" strokeWidth="1.7" aria-hidden="true" />{/if}
            {relationText(item.relation)}
          </span>
        </Button>
      </li>
    {/each}
  </ul>
  {#if missing?.length}
    <p class="mt-2 text-[length:var(--text-whisper-lg)] leading-relaxed text-[var(--text-tertiary)]" data-testid="related-missing">
      {$localizedText.editor.missingLinks}: {missing.join(', ')}
    </p>
  {/if}
  {#if graph.nodes.length > 1}
    <p class="{labelClass} mt-3">{$localizedText.editor.localGraph}</p>
    <!-- A shortcut for the pointer: the list above is the accessible way to open these notes. -->
    <svg viewBox="0 0 240 180" class="h-44 w-full" aria-hidden="true" data-testid="local-graph">
      {#each graph.edges as edge (`${edge.from}->${edge.to}`)}
        <line x1={edge.x1} y1={edge.y1} x2={edge.x2} y2={edge.y2} class="stroke-[var(--border-subtle)]" stroke-width="1.2" />
      {/each}
      {#each graph.nodes as node (node.path)}
        <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
        <g class={node.center ? '' : 'cursor-pointer'} data-testid={node.center ? undefined : 'local-graph-node'} on:click={() => { if (!node.center) dispatch('open', { path: node.path, name: node.title }); }}>
          <title>{node.title}</title>
          <circle cx={node.x} cy={node.y} r={14} fill="transparent" />
          <circle cx={node.x} cy={node.y} r={node.center ? 6 : 4.5} class={node.center ? 'fill-[var(--text-primary)]' : 'fill-[var(--text-tertiary)]'} />
        </g>
        <!-- A crowd of names smears into one line: past a dozen only the title tip (hover) names a dot. -->
        {#if graph.nodes.length <= 12 || node.center}
          <text x={node.x} y={node.y + 17} text-anchor="middle" font-size="9" class="fill-[var(--text-secondary)]">{truncateLabel(node.title)}</text>
        {/if}
      {/each}
    </svg>
  {/if}
  {#if mentions.length > 0}
    <p class="{labelClass} mt-3">{$localizedText.editor.unlinkedMentions}</p>
    <ul class="-mx-1 max-h-48 overflow-y-auto">
      {#each mentions as item (item.path)}
        <li class="flex min-w-0 items-center justify-between gap-3 rounded-ui px-2 py-1.5 text-xs">
          <span class="min-w-0">
            <span class="block truncate font-medium text-[var(--text-primary)]">{item.title}</span>
            <span class="block truncate text-[length:var(--text-whisper-lg)] text-[var(--text-tertiary)]">{$localizedText.editor.mentionOf.replace('{phrase}', item.phrase)}</span>
          </span>
          <Button
            variant="text"
            size="sm"
            data-testid="link-mention-button"
            class="shrink-0"
            on:click={() => dispatch('linkmention', item)}
          >{$localizedText.editor.linkMention}</Button>
        </li>
      {/each}
    </ul>
  {/if}
  <div class="mt-3 flex justify-end">
    <Button
      variant="text"
      size="sm"
      data-testid="show-on-map"
      on:click={() => dispatch('showmap')}
    >
      <Waypoints size="14" strokeWidth="1.7" aria-hidden="true" />{$localizedText.editor.showOnMap}
    </Button>
  </div>
  {#if mentionFailed}
    <p class="mt-2 text-xs text-[var(--red-text)]" role="status">{$localizedText.editor.linkMentionFailed}</p>
  {/if}
</div>
