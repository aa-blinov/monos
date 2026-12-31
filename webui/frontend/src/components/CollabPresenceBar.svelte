<script>
  import { collabColorFor, collabDisplayName } from '../lib/cloud/collab-identity.js';
  import { cloudSession } from '../lib/cloud/session.js';
  import { locale } from '../lib/strings.js';

  export let peers = [];
  export let status = '';
  export let currentUserId = '';

  $: selfId = currentUserId || $cloudSession?.user?.id || '';
  $: otherPeers = selfId ? peers.filter((p) => p?.id !== selfId) : peers;
  $: isRu = $locale === 'ru';
  $: label = status === 'reconnecting' || status === 'connecting'
    ? (isRu ? 'Подключение…' : 'Connecting…')
    : status === 'disconnected'
      ? (isRu ? 'Нет связи' : 'Offline')
      : (isRu ? `${otherPeers.length} онлайн` : `${otherPeers.length} online`);
  $: statusColor = status === 'connected'
    ? 'var(--green)'
    : status === 'reconnecting' || status === 'connecting'
      ? 'var(--yellow)'
      : status === 'disconnected'
        ? 'var(--red)'
        : 'var(--text-tertiary)';
  $: showConnectionStatus = status === 'reconnecting' || status === 'connecting' || status === 'disconnected';
  $: peerTooltip = otherPeers.map((p) => p.email).filter(Boolean).join(', ');
  $: barTitle = peerTooltip ? `${label} (${peerTooltip})` : label;
  $: visiblePeers = otherPeers.slice(0, 4);
  $: extraCount = Math.max(0, otherPeers.length - visiblePeers.length);
</script>

{#if otherPeers.length > 0 || status === 'reconnecting' || status === 'disconnected'}
  <div
    class="flex shrink-0 items-center gap-1.5"
    data-testid="collab-presence-bar"
    aria-label={label}
    title={barTitle}
  >
    {#if showConnectionStatus}
      <span
        class="inline-block h-2 w-2 shrink-0 rounded-full"
        style="background: {statusColor};"
        aria-hidden="true"
      ></span>
    {/if}
    {#if visiblePeers.length > 0}
      <div class="flex items-center -space-x-1.5">
        {#each visiblePeers as peer (peer.id || peer.email)}
          {@const color = collabColorFor(peer.id || peer.email)}
          {@const name = collabDisplayName(peer.email)}
          <span
            class="inline-flex h-6 w-6 items-center justify-center rounded-full border-2 bg-[var(--bg-primary)] text-[length:var(--text-whisper)] font-semibold text-[var(--text-primary)]"
            style="border-color: {color};"
            title={peer.email ? `${peer.email}${peer.permission === 'read' ? (isRu ? ' (чтение)' : ' (read)') : ''}` : name}
          >{name.slice(0, 1).toUpperCase()}</span>
        {/each}
        {#if extraCount > 0}
          <span
            class="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[length:var(--text-whisper)] font-medium text-[var(--text-secondary)]"
          >+{extraCount}</span>
        {/if}
      </div>
    {/if}
    {#if showConnectionStatus}
      <span class="hidden text-xs text-[var(--text-tertiary)] sm:inline" data-testid="collab-status-label">{label}</span>
    {/if}
  </div>
{/if}
