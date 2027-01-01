<script>
  import { createEventDispatcher, onMount } from 'svelte';
  import { Button, Modal, Notice, Portal } from '@monos/ui';
  import { listOfflineConflicts, resolveOfflineConflict } from '../lib/cloud/offline.js';
  import { copyPathCandidates, isNoteExistsError } from '../lib/vault/conflict.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { localizedText, locale } from '../lib/strings.js';
  import { interfaceDateTime } from '../lib/date-format.js';
  import { announceNotesPulled } from '../lib/note-refresh.js';

  export let open = false;
  export let userId = '';

  const dispatch = createEventDispatcher();
  let conflicts = [];
  let loading = false;
  let busyId = '';
  let error = '';
  let status = '';

  async function refresh() {
    if (!userId) {
      conflicts = [];
      return;
    }
    loading = true;
    error = '';
    try {
      conflicts = await listOfflineConflicts(userId);
    } catch {
      conflicts = [];
    } finally {
      loading = false;
    }
  }

  $: if (open && userId) void refresh();

  onMount(() => {
    if (open && userId) void refresh();
  });

  function formatStamp(value) {
    if (!value) return '';
    return interfaceDateTime(new Date(value).toISOString(), $locale);
  }

  async function saveAsCopy(conflict) {
    if (!conflict || busyId) return;
    busyId = conflict.conflictKey;
    error = '';
    status = '';
    try {
      const runtime = getVaultRuntime();
      const basePath = String(conflict.path || `${conflict.title || conflict.noteId}.md`).replace(/^notes\/?/, '');
      const portablePath = basePath.endsWith('.md') ? basePath : `${basePath}.md`;
      let created = null;
      for (const candidate of copyPathCandidates(portablePath, 100)) {
        try {
          created = await runtime.adapter.createNoteAt({
            portablePath: candidate,
            content: conflict.content,
            allowOfflineQueue: false,
          });
          break;
        } catch (err) {
          if (isNoteExistsError(err)) continue;
          throw err;
        }
      }
      if (!created) throw new Error($localizedText.cloud.offline.copyFailed);
      await resolveOfflineConflict(userId, conflict.conflictKey);
      conflicts = conflicts.filter((item) => item.conflictKey !== conflict.conflictKey);
      status = $localizedText.cloud.offline.copyCreated;
      announceNotesPulled();
      dispatch('resolved', { action: 'copy', conflict, created });
    } catch (err) {
      error = err?.body?.detail || err?.message || $localizedText.cloud.offline.copyFailed;
    } finally {
      busyId = '';
    }
  }

  function openOriginal(conflict) {
    if (!conflict?.noteId) return;
    dispatch('openNote', { noteId: conflict.noteId });
    dispatch('close');
  }

  async function discard(conflict) {
    if (!conflict || busyId) return;
    busyId = conflict.conflictKey;
    error = '';
    try {
      await resolveOfflineConflict(userId, conflict.conflictKey);
      conflicts = conflicts.filter((item) => item.conflictKey !== conflict.conflictKey);
      dispatch('resolved', { action: 'discard', conflict });
    } finally {
      busyId = '';
    }
  }
</script>

<Portal>
<Modal
  {open}
  size="md"
  title={$localizedText.cloud.offline.conflictsTitle}
  closeLabel={$localizedText.modal.close}
  on:close={() => dispatch('close')}
>
  <div class="space-y-4" data-testid="offline-conflicts-modal">
    <p class="text-xs leading-relaxed text-[var(--text-secondary)]">
      {$localizedText.cloud.offline.conflictsHint}
    </p>
    {#if status}
      <Notice tone="success">{status}</Notice>
    {/if}
    {#if error}
      <Notice tone="danger">{error}</Notice>
    {/if}
    {#if loading}
      <p class="py-4 text-center text-xs text-[var(--text-tertiary)]">{$localizedText.sidebar.loading}</p>
    {:else if conflicts.length === 0}
      <p class="py-4 text-center text-xs text-[var(--text-tertiary)]">{$localizedText.cloud.offline.noConflicts}</p>
    {:else}
      <ul class="space-y-3">
        {#each conflicts as conflict (conflict.conflictKey)}
          <li class="space-y-2 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-3" data-testid="offline-conflict-item">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <span class="min-w-0 truncate text-sm font-semibold text-[var(--text-primary)]">
                {conflict.title || conflict.path || conflict.noteId}
              </span>
              {#if conflict.detectedAt}
                <span class="shrink-0 text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">
                  {formatStamp(conflict.detectedAt)}
                </span>
              {/if}
            </div>
            {#if conflict.excerpt}
              <p class="line-clamp-2 text-xs text-[var(--text-secondary)]">{conflict.excerpt}</p>
            {/if}
            <div class="flex flex-wrap items-center justify-end gap-2 pt-1">
              <Button
                variant="text"
                size="sm"
                type="button"
                class="normal-case tracking-normal font-medium !text-[var(--red-text)]"
                disabled={Boolean(busyId)}
                on:click={() => void discard(conflict)}
              >
                {$localizedText.cloud.offline.discardDraft}
              </Button>
              <Button
                variant="text"
                size="sm"
                type="button"
                class="normal-case tracking-normal font-medium"
                disabled={Boolean(busyId)}
                on:click={() => openOriginal(conflict)}
              >
                {$localizedText.cloud.offline.openOriginal}
              </Button>
              <Button
                variant="text"
                size="sm"
                type="button"
                class="normal-case tracking-normal font-semibold"
                disabled={Boolean(busyId)}
                loading={busyId === conflict.conflictKey}
                on:click={() => void saveAsCopy(conflict)}
              >
                {$localizedText.cloud.offline.saveAsCopy}
              </Button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</Modal>
</Portal>
