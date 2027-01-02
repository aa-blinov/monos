<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, Checkbox, FieldControl, SelectField } from '@monos/ui';
  import { collapse } from '../lib/motion.js';
  import { ChevronRight, Copy, ExternalLink, Trash2 } from 'lucide-svelte';
  import { locale, localizedText } from '../lib/strings.js';
  import { interfaceDateTime } from '../lib/date-format.js';

  export let shared = false;
  export let url = '';
  export let fullUrl = '';
  export let hasPassword = false;
  export let expiresAt = null;
  export let customDomain = '';
  export let copied = false;
  export let busy = false;
  export let mode = 'note'; // 'note' | 'folder'
  export let title = '';
  export let password = '';
  export let expiresInDays = '';
  export let lang = 'ru';
  export let allowCopy = true;
  export let domain = '';
  export let optionsOpen = false;

  const dispatch = createEventDispatcher();
  $: s = $localizedText.cloud.sharing;
  $: isFolder = mode === 'folder';
  $: displayUrl = fullUrl || (url && typeof window !== 'undefined' ? `${window.location.origin}${url}` : url);
</script>

{#if shared}
  <div
    class="{isFolder ? 'space-y-3 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] p-3' : 'space-y-2'}"
    data-testid={isFolder ? 'folder-share-published-card' : undefined}
  >
    <div class="truncate rounded-ui border border-[var(--border-subtle)] font-mono text-xs text-[var(--text-primary)] {isFolder ? 'bg-[var(--bg-primary)] px-3 py-2' : 'bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-2 py-1.5'}">{displayUrl}</div>
    {#if hasPassword || customDomain || expiresAt}
      <p class="text-xs text-[var(--text-tertiary)]">
        {#if customDomain}{customDomain}{/if}{#if customDomain && hasPassword}, {/if}{#if hasPassword}{s.protected}{/if}{#if (customDomain || hasPassword) && expiresAt} ({$locale === 'ru' ? 'до' : 'until'} {interfaceDateTime(new Date(expiresAt), $locale)}){:else if expiresAt}{$locale === 'ru' ? 'Действует до' : 'Expires'} {interfaceDateTime(new Date(expiresAt), $locale)}{/if}
      </p>
    {/if}
    <div class="flex flex-wrap items-center justify-end {isFolder ? 'gap-2' : 'gap-1.5'}">
      <Button variant="text" size="sm" disabled={busy} class="font-medium normal-case tracking-normal text-[var(--red-text)]" on:click={() => dispatch('revoke')}>
        <Trash2 size={isFolder ? '14' : '12'} strokeWidth="1.7" aria-hidden="true" />
        <span>{isFolder ? s.unpublishBtn : s.revokeLink}</span>
      </Button>
      <a href={url} target="_blank" rel="noopener noreferrer" class="inline-flex h-8 items-center rounded-ui px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] {isFolder ? 'gap-1.5 font-medium hover:bg-[var(--bg-secondary)]' : 'gap-1'}">
        <ExternalLink size={isFolder ? '14' : '12'} strokeWidth="1.7" aria-hidden="true" />
        <span>{s.open}</span>
      </a>
      <Button variant="secondary" size="sm" class="font-medium normal-case tracking-normal" on:click={() => dispatch('copy')}>
        <Copy size={isFolder ? '14' : '12'} strokeWidth="1.7" aria-hidden="true" />
        <span>{copied ? s.copied : s.copy}</span>
      </Button>
    </div>
  </div>
{:else}
  <form class={isFolder ? 'space-y-3' : 'space-y-2.5'} on:submit|preventDefault={() => dispatch('create')}>
    {#if isFolder}
      <FieldControl variant="boxed" size="sm" type="text" bind:value={title} placeholder={s.publishTitle} class="w-full" />
    {:else}
      <p class="text-xs leading-relaxed text-[var(--text-tertiary)]">{s.publicLinkHint}</p>
    {/if}
    <div class="border-t border-[var(--border-subtle)] pt-1.5">
      <button
        type="button"
        data-testid={isFolder ? 'folder-publish-options-toggle' : 'share-link-options-toggle'}
        aria-expanded={optionsOpen}
        class="flex h-7 max-sm:min-h-11 w-full items-center justify-between gap-2 rounded-ui px-1 text-left text-xs text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
        on:click={() => { optionsOpen = !optionsOpen; }}
      >
        <span>{s.moreOptions}</span>
        <ChevronRight size="14" strokeWidth="1.7" class="shrink-0 transition-transform {optionsOpen ? 'rotate-90' : ''}" aria-hidden="true" />
      </button>
      {#if optionsOpen}
        <div in:collapse out:collapse class="mt-2 {isFolder ? 'space-y-2.5' : 'space-y-2'}">
          {#if isFolder}
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <FieldControl variant="boxed" size="sm" type="password" bind:value={password} placeholder={s.passwordPlaceholder} class="w-full" />
              <FieldControl variant="boxed" size="sm" type="number" min="1" max="3650" bind:value={expiresInDays} placeholder={s.daysPlaceholder} class="w-full" />
            </div>
            <SelectField
              variant="boxed"
              size="sm"
              aria-label={s.siteLangLabel}
              bind:value={lang}
              options={[
                { value: 'ru', label: 'Русский' },
                { value: 'en', label: 'English' },
              ]}
              class="w-full"
            />
            <div class="space-y-1">
              <FieldControl variant="boxed" size="sm" type="text" bind:value={domain} placeholder={s.publishDomain} class="w-full" data-testid="folder-publish-domain" />
              <p class="text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{s.publishDomainHint}</p>
            </div>
            <div class="flex min-h-7 max-sm:min-h-11 items-center">
              <Checkbox bind:checked={allowCopy}>{s.publishAllowCopy}</Checkbox>
            </div>
          {:else}
            <FieldControl variant="boxed" size="sm" type="password" bind:value={password} placeholder={s.passwordPlaceholder} class="w-full" />
            <div class="grid grid-cols-2 gap-2">
              <FieldControl variant="boxed" size="sm" type="number" min="1" max="3650" bind:value={expiresInDays} placeholder={s.daysPlaceholder} class="w-full" />
              <SelectField
                variant="boxed"
                size="sm"
                aria-label={s.langLabel}
                bind:value={lang}
                options={[
                  { value: 'ru', label: 'Русский' },
                  { value: 'en', label: 'English' },
                ]}
                class="w-full"
              />
            </div>
          {/if}
        </div>
      {/if}
    </div>
    <div class="flex justify-end">
      <Button variant="primary" size="sm" type="submit" disabled={busy} class="h-8 max-sm:h-11 font-medium normal-case tracking-normal">
        {isFolder ? s.publishBtn : s.createLink}
      </Button>
    </div>
  </form>
{/if}
