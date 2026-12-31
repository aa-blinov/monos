<script>
  /**
   * One confirmation surface for every destructive action.
   *
   * Native `confirm()` announces a browser tool at the highest-stakes moment
   * in the app; this announces the same care as the rest of the system. Square
   * panel, text-only uppercase footer pair — the same geometry as every other
   * modal, so the delete flow never looks like it came from somewhere else.
   */
  import { createEventDispatcher } from 'svelte';
  import { Button, Modal, Portal } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  export let title = '';
  export let message = '';
  export let confirmLabel = '';
  export let cancelLabel = '';
  export let danger = false;

  const dispatch = createEventDispatcher();

  $: resolvedConfirm = confirmLabel || $localizedText.modal.confirm;
  $: resolvedCancel = cancelLabel || $localizedText.modal.cancel;

  function confirm() {
    dispatch('confirm');
  }

  function cancel() {
    dispatch('cancel');
  }
</script>

<Portal><Modal open={true} closeLabel={$localizedText.modal.close} {title} widthClass="w-96" closeOnEscape={true} on:close={cancel}>
  {#if message}
    <p class="text-sm leading-relaxed text-[var(--text-secondary)] break-anywhere">{message}</p>
  {/if}

  <div class="mt-6 flex items-center justify-end gap-2">
    <Button variant="secondary" size="sm"
      type="button"
      on:click={cancel}
    >
      {resolvedCancel}
    </Button>
    <Button variant={danger ? 'danger' : 'primary'} size="sm"
      type="button"
      on:click={confirm}
    >
      {resolvedConfirm}
    </Button>
  </div>
</Modal></Portal>

<style>
  .break-anywhere {
    overflow-wrap: anywhere;
    word-break: break-word;
  }
</style>
