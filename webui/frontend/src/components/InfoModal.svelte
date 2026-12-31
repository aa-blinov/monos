<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, Modal, Portal } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  /** Title shown in the modal header. */
  export let title = '';
  /** Optional subtitle or hint above the main content. */
  export let hint = '';
  /** Main message body. */
  export let message = '';
  /** Optional detail card (object with name and path). */
  export let detail = null;
  /** Width class passed to the kit Modal. */
  export let widthClass = 'w-[min(92vw,28rem)]';
  /** Label for the secondary button (left). Empty to hide. */
  export let secondaryLabel = '';
  /** Label for the primary button (right). Empty to hide. */
  export let primaryLabel = '';
  /** Style for the primary button (font weight). */
  export let primaryStyle = 'bold';

  const dispatch = createEventDispatcher();
</script>

<Portal><Modal open={true} closeLabel={$localizedText.modal.close} {title} {widthClass} closeOnEscape={true} on:close={() => dispatch('close')}>
  <div class="space-y-4">
    {#if hint}
      <p class="break-words text-sm leading-relaxed text-[var(--text-secondary)]">
        {hint}
      </p>
    {/if}
    {#if detail}
      <div class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_35%,transparent)] px-4 py-3">
        <div class="truncate break-words text-sm font-semibold">{detail.name}</div>
        <div class="mt-1 truncate break-words text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{detail.path?.replace(/^notes\//, '')}</div>
      </div>
    {/if}
    {#if message}
      <p class="break-words text-sm leading-relaxed text-[var(--text-secondary)]">
        {message}
      </p>
    {/if}
  </div>
  <div class="mt-6 flex flex-wrap items-center justify-end gap-2 max-sm:flex-col-reverse max-sm:items-stretch">
    {#if secondaryLabel}
      <Button variant="secondary" size="sm"
        type="button"
        on:click={() => dispatch('secondary')}
        class="h-8 max-sm:min-h-11 px-3 text-xs font-medium normal-case tracking-normal"
      >
        {secondaryLabel}
      </Button>
    {/if}
    {#if primaryLabel}
      <Button variant={primaryStyle === 'bold' ? 'primary' : 'secondary'} size="sm"
        type="button"
        on:click={() => dispatch('primary')}
        class="h-8 max-sm:min-h-11 px-3 text-xs font-semibold normal-case tracking-normal"
      >
        {primaryLabel}
      </Button>
    {/if}
  </div>
</Modal></Portal>
