<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl } from '@monos/ui';
  import { Copy, ExternalLink, Link2, Trash2 } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { locale } from '../lib/strings.js';

  const dispatch = createEventDispatcher();

  export let noteId = '';
  export let folderPath = '';
  export let panelClass = '';
  export let labelClass = '';
  export let focusAction;

  let loading = true;
  let loadSeq = 0;
  let busy = false;
  let error = '';
  let share = { shared: false };
  let password = '';
  let expiresInDays = '';
  let copied = false;

  $: isRu = $locale === 'ru';
  $: labels = isRu
    ? {
        title: 'Публичная ссылка',
        create: 'Создать ссылку',
        copy: 'Копировать',
        copied: 'Скопировано',
        open: 'Открыть',
        revoke: 'Удалить ссылку',
        passwordPlaceholder: 'Пароль (необязательно)',
        daysPlaceholder: 'Дней до истечения',
        protected: 'Защищена паролем',
      }
    : {
        title: 'Public link',
        create: 'Create link',
        copy: 'Copy',
        copied: 'Copied',
        open: 'Open',
        revoke: 'Revoke link',
        passwordPlaceholder: 'Password (optional)',
        daysPlaceholder: 'Expires in days',
        protected: 'Password protected',
      };

  $: fullUrl = share?.url && typeof window !== 'undefined' ? `${window.location.origin}${share.url}` : '';

  async function loadShare(id) {
    const seq = ++loadSeq;
    if (!id) {
      share = { shared: false };
      error = '';
      loading = false;
      return;
    }
    loading = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/share`);
      if (seq === loadSeq) share = res;
    } catch (err) {
      if (seq === loadSeq) error = err?.body?.detail || err?.message || 'Failed to load share state';
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  async function createShare() {
    if (!noteId || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      const days = Number(expiresInDays);
      share = await runtime.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(noteId)}/share`, {
        password: password || null,
        expiresInDays: Number.isFinite(days) && days > 0 ? days : null,
      });
      password = '';
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to create share link';
    } finally {
      busy = false;
    }
  }

  async function revokeShare() {
    if (!noteId || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      share = await runtime.adapter.cloudDel(`/api/cloud/notes/${encodeURIComponent(noteId)}/share`);
    } catch (err) {
      error = err?.message || 'Failed to revoke share link';
    } finally {
      busy = false;
    }
  }

  async function copyUrl() {
    if (!fullUrl) return;
    try {
      await navigator.clipboard.writeText(fullUrl);
      copied = true;
      setTimeout(() => { copied = false; }, 1800);
    } catch { /* ignore */ }
  }

  $: void loadShare(noteId);
</script>

<div use:focusAction role="dialog" aria-label={labels.title} data-testid="property-panel" data-panel="share" class="{panelClass} w-72 sm:left-auto sm:right-0">
  <p class={labelClass}><Link2 size="12" strokeWidth="1.7" class="mr-1 inline" />{labels.title}</p>
  {#if loading}
    <p class="text-xs text-[var(--text-tertiary)]">…</p>
  {:else if share?.shared}
    <div class="space-y-2">
      <div class="truncate rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-2 py-1.5 font-mono text-xs text-[var(--text-primary)]">{fullUrl}</div>
      {#if share.hasPassword}
        <p class="text-xs text-[var(--text-tertiary)]">{labels.protected}</p>
      {/if}
      <div class="flex flex-wrap items-center gap-1.5">
        <Button variant="secondary" size="sm" on:click={copyUrl}>
          <Copy size="12" strokeWidth="1.7" class="mr-1" />{copied ? labels.copied : labels.copy}
        </Button>
        <a href={share.url} target="_blank" rel="noopener noreferrer" class="inline-flex h-8 items-center rounded-ui px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <ExternalLink size="12" strokeWidth="1.7" class="mr-1" />{labels.open}
        </a>
        <Button variant="text" size="sm" disabled={busy} class="ml-auto text-[var(--red-text)]" on:click={revokeShare}>
          <Trash2 size="12" strokeWidth="1.7" class="mr-1" />{labels.revoke}
        </Button>
      </div>
    </div>
  {:else}
    <form class="space-y-2" on:submit|preventDefault={createShare}>
      <FieldControl type="password" bind:value={password} placeholder={labels.passwordPlaceholder} class="h-8 text-xs" />
      <FieldControl type="number" min="1" max="3650" bind:value={expiresInDays} placeholder={labels.daysPlaceholder} class="h-8 text-xs" />
      <Button variant="primary" size="sm" type="submit" disabled={busy} class="w-full">{labels.create}</Button>
    </form>
  {/if}
  {#if error}
    <p role="alert" class="mt-2 text-xs text-[var(--red-text)]">{error}</p>
  {/if}
  {#if folderPath}
    <button
      type="button"
      data-testid="share-panel-publish-folder"
      class="mt-2 block w-full border-t border-[var(--border-subtle)] pt-2 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      on:click={() => dispatch('openFolderShare', { folderPath, tab: 'publish' })}
    >{isRu ? 'Опубликовать или открыть весь раздел' : 'Share or publish entire section'}</button>
  {/if}
</div>
