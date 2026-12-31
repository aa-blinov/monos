<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl, Modal, Portal } from '@monos/ui';

  export let open = false;
  export let title = '';
  export let closeLabel = 'Close';
  export let description = '';
  export let value = '';
  export let placeholder = '';
  export let confirmLabel = 'OK';
  export let cancelLabel = 'Cancel';
  export let error = '';
  export let busy = false;
  export let inputTestid = '';
  export let confirmTestid = '';

  const dispatch = createEventDispatcher();

  function submit() {
    if (busy) return;
    dispatch('submit', value);
  }

  function cancel() {
    if (busy) return;
    dispatch('close');
  }

  function handleKeydown(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }
</script>

{#if open}
  <Portal>
    <Modal open={true} {title} {closeLabel} widthClass="w-[min(92vw,28rem)]" closeOnEscape={true} on:close={cancel}>
      <form class="space-y-4" on:submit|preventDefault={submit}>
        {#if description}
          <p class="text-xs leading-relaxed text-[var(--text-secondary)]">{description}</p>
        {/if}
        <FieldControl
          variant="boxed"
          size="md"
          type="text"
          {placeholder}
          bind:value
          disabled={busy}
          data-testid={inputTestid || undefined}
          on:keydown={handleKeydown}
        />
        {#if error}
          <p role="alert" class="text-xs leading-relaxed text-[var(--red-text)]">{error}</p>
        {/if}
        <div class="mt-6 flex items-center justify-end gap-2">
          <Button variant="secondary" size="sm" disabled={busy} on:click={cancel} class="h-8 px-3 text-xs font-medium normal-case tracking-normal">{cancelLabel}</Button>
          <Button variant="primary" size="sm" type="submit" disabled={busy} data-testid={confirmTestid || undefined} class="h-8 px-3 text-xs font-semibold normal-case tracking-normal">
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  </Portal>
{/if}
