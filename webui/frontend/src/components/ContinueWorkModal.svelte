<script>
  import { localizedText } from '../lib/strings.js';
  import { displayNoteName, recentPathLabel } from '../lib/sidebar-utils.js';
  import { Button, Card, Modal, Portal } from '@monos/ui';

  export let open = false;
  export let notes = [];
  export let onClose = () => {};
  export let onOpenNote = () => {};
  export let onOpenAll = () => {};
</script>

{#if open}
  <Portal><Modal open={true} closeLabel={$localizedText.modal.close}
    title={$localizedText.app.continueWork.modalTitle}
    widthClass="w-[min(92vw,36rem)]"
    closeOnEscape={true}
    on:close={onClose}
  >
    <div class="space-y-2">
      {#each notes.slice(0, 6) as note (note.path)}
        <Card
          as="button"
          type="button"
          interactive
          padding="none"
          class="w-full flex flex-col items-start justify-start gap-0 p-3 text-left normal-case"
          on:click={() => onOpenNote(note)}
        >
          <span class="block truncate text-sm font-semibold tracking-tight">{displayNoteName(note)}</span>
          <span class="mt-1 block truncate text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{recentPathLabel(note, $localizedText.sidebar?.modals?.root)}</span>
        </Card>
      {/each}
    </div>
    <div class="mt-6 flex items-center justify-end gap-2">
      <Button variant="secondary" size="md" on:click={onClose}>{$localizedText.sidebar.modals.cancel}</Button>
      <Button variant="primary" size="md" on:click={onOpenAll}>{$localizedText.app.continueWork.all}</Button>
    </div>
  </Modal></Portal>
{/if}
