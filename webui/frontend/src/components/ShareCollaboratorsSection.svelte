<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl, IconButton, SelectField } from '@monos/ui';
  import { Trash2 } from 'lucide-svelte';
  import { collabColorFor, collabDisplayName } from '../lib/cloud/collab-identity.js';
  import { localizedText } from '../lib/strings.js';

  export let collaborators = [];
  export let email = '';
  export let permission = 'comment';
  export let busy = false;
  export let compact = false;
  export let showHeading = false;
  export let rowTestid = '';
  export let readWriteLabel = '';
  export let emailPlaceholder = '';
  export let emailAriaLabel = '';
  export let submitLabel = '';

  const dispatch = createEventDispatcher();

  $: s = $localizedText.cloud.sharing;
  $: writeText = readWriteLabel || s.readWrite;
  $: permissionOptions = [
    { value: 'write', label: writeText },
    { value: 'comment', label: s.commentOnly },
    { value: 'read', label: s.readOnly },
  ];
</script>

<form class="space-y-2" on:submit|preventDefault={() => dispatch('add')}>
  <FieldControl
    variant="boxed"
    size="sm"
    type="email"
    bind:value={email}
    placeholder={emailPlaceholder || s.emailPlaceholder}
    aria-label={emailAriaLabel || s.emailPlaceholder}
    class="w-full"
  />
  <div class="flex items-center gap-2">
    <SelectField
      variant="boxed"
      size="sm"
      bind:value={permission}
      options={permissionOptions}
      class="flex-1"
    />
    <Button
      variant="primary"
      size="sm"
      type="submit"
      disabled={busy || !email.trim()}
      class="shrink-0 font-medium normal-case tracking-normal {compact ? '' : 'h-7 px-3 text-xs'}"
    >
      {submitLabel || s.add}
    </Button>
  </div>
</form>

<div class={compact ? 'mt-3' : 'space-y-2 pt-1'}>
  {#if showHeading}
    <h3 class="text-xs font-medium text-[var(--text-secondary)]">{s.currentAccess}</h3>
  {/if}
  {#if collaborators.length === 0}
    <p class="rounded-ui border border-dashed border-[var(--border-subtle)] text-center text-xs text-[var(--text-tertiary)] {compact ? 'px-2 py-3' : 'px-3 py-4'}">{s.emptyAccess}</p>
  {:else}
    <div class="divide-y divide-[var(--border-subtle)] rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)]">
      {#each collaborators as c (c.id)}
        <div
          class="flex items-center {compact ? 'gap-2 px-2 py-2' : 'gap-3 px-3 py-2.5'}"
          data-testid={rowTestid || undefined}
        >
          {#if compact}
            <span
              class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[length:var(--text-whisper)] font-semibold text-[var(--monos-avatar-ink)]"
              style="background: {collabColorFor(c.targetEmail)};"
              aria-hidden="true"
            >{collabDisplayName(c.targetEmail).slice(0, 1).toUpperCase()}</span>
          {:else}
            <span
              class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-[var(--monos-avatar-ink)]"
              style="background: {collabColorFor(c.targetEmail)};"
              aria-hidden="true"
            >{collabDisplayName(c.targetEmail).slice(0, 1).toUpperCase()}</span>
          {/if}
          <div class="min-w-0 flex-1 space-y-1">
            <p class="truncate font-medium text-[var(--text-primary)] {compact ? 'text-xs' : 'text-sm'}">{c.targetEmail}</p>
            <SelectField
              variant="boxed"
              size="sm"
              value={c.permission}
              disabled={busy}
              aria-label={c.targetEmail}
              options={permissionOptions}
              on:change={(e) => dispatch('updateRole', { id: c.id, permission: e.currentTarget.value })}
            />
          </div>
          <IconButton
            bare
            class="inline-flex shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] transition hover:bg-[color-mix(in_srgb,var(--red)_10%,transparent)] hover:text-[var(--red-text)] {compact ? 'h-7 w-7 max-sm:h-11 max-sm:w-11' : 'h-8 w-8 max-sm:h-11 max-sm:w-11'}"
            label={s.revoke}
            disabled={busy}
            on:click={() => dispatch('remove', c.id)}
          >
            <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />
          </IconButton>
        </div>
      {/each}
    </div>
  {/if}
</div>
