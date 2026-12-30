<script>
  import { collabColorFor, collabDisplayName } from '../lib/cloud/collab.js';
  import { locale } from '../lib/strings.js';

  export let peers = [];
  export let status = '';

  $: isRu = $locale === 'ru';
  $: label = isRu
    ? `${peers.length} онлайн`
    : `${peers.length} online`;
  $: statusColor = status === 'connected'
    ? 'var(--green)'
    : status === 'reconnecting' || status === 'connecting'
      ? 'var(--yellow)'
      : 'var(--text-tertiary)';
  $: visiblePeers = peers.slice(0, 4);
  $: extraCount = Math.max(0, peers.length - visiblePeers.length);
</script>

{#if peers.length > 0}
  <div
    class="flex shrink-0 items-center gap-1.5"
    data-testid="collab-presence-bar"
    aria-label={label}
    title={peers.map((p) => p.email).filter(Boolean).join(', ')}
  >
    <span
      class="inline-block h-2 w-2 shrink-0 rounded-full"
      style="background: {statusColor};"
      aria-hidden="true"
    ></span>
    <div class="flex items-center -space-x-1.5">
      {#each visiblePeers as peer (peer.id || peer.email)}
        {@const color = collabColorFor(peer.id || peer.email)}
        {@const name = collabDisplayName(peer.email)}
        <span
          class="inline-flex h-7 w-7 items-center justify-center rounded-full border-2 bg-[var(--bg-primary)] text-xs font-semibold text-[var(--text-primary)]"
          style="border-color: {color};"
          title={peer.email ? `${peer.email}${peer.permission === 'read' ? (isRu ? ' (чтение)' : ' (read)') : ''}` : name}
        >{name.slice(0, 1).toUpperCase()}</span>
      {/each}
      {#if extraCount > 0}
        <span
          class="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-xs font-medium text-[var(--text-secondary)]"
        >+{extraCount}</span>
      {/if}
    </div>
    <span class="hidden text-xs text-[var(--text-tertiary)] sm:inline">{label}</span>
  </div>
{/if}
