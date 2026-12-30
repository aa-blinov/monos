<script>
  import { onMount } from 'svelte';
  import { Button, FieldControl, Spinner } from '@monos/ui';
  import { Folder, Users, Trash2, ArrowLeft } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { locale } from '../lib/strings.js';

  let loading = true;
  let error = '';
  let status = '';
  let outgoing = [];
  let incoming = [];
  let folders = [];

  let shareFolder = '';
  let shareEmail = '';
  let sharePermission = 'read';
  let busy = false;

  let activeShare = null;
  let sharedNotes = [];
  let activeNote = null;
  let editContent = '';
  let savingNote = false;

  $: isRu = $locale === 'ru';
  $: labels = isRu
    ? {
        title: 'Общие папки',
        shareHeading: 'Поделиться папкой с пользователем Monos',
        folder: 'Папка',
        email: 'Email пользователя',
        permission: 'Доступ',
        readOnly: 'Только чтение',
        readWrite: 'Чтение и запись',
        shareBtn: 'Поделиться',
        outgoing: 'Я поделился',
        incoming: 'Доступные мне',
        empty: 'Пока нет общих папок.',
        revoke: 'Отозвать',
        leave: 'Выйти',
        back: 'К папкам',
        save: 'Сохранить',
        saved: 'Сохранено',
      }
    : {
        title: 'Shared Folders',
        shareHeading: 'Share a folder with another Monos user',
        folder: 'Folder',
        email: 'User email',
        permission: 'Access',
        readOnly: 'Read only',
        readWrite: 'Read & write',
        shareBtn: 'Share folder',
        outgoing: 'Shared by me',
        incoming: 'Shared with me',
        empty: 'No shared folders yet.',
        revoke: 'Revoke',
        leave: 'Leave',
        back: 'Back to folders',
        save: 'Save',
        saved: 'Saved',
      };

  async function loadAll() {
    loading = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      const [shares, dirs] = await Promise.all([
        runtime.adapter.cloudGet('/api/cloud/shares/folders'),
        runtime.adapter.cloudGet('/api/cloud/directories'),
      ]);
      outgoing = shares?.outgoing || [];
      incoming = shares?.incoming || [];
      folders = (Array.isArray(dirs) ? dirs : []).map((d) => String(d).replace(/^notes\/?/, '')).filter(Boolean);
      if (!shareFolder && folders.length) shareFolder = folders[0];
    } catch (err) {
      error = err?.message || 'Failed to load shared folders';
    } finally {
      loading = false;
    }
  }

  async function createShare() {
    if (!shareFolder || !shareEmail || busy) return;
    busy = true;
    error = '';
    status = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPost('/api/cloud/shares/folders', {
        folderPath: shareFolder,
        email: shareEmail.trim(),
        permission: sharePermission,
      });
      shareEmail = '';
      await loadAll();
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to share folder';
    } finally {
      busy = false;
    }
  }

  async function removeShare(id) {
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/shares/folders/${encodeURIComponent(id)}`);
      if (activeShare?.id === id) {
        activeShare = null;
        activeNote = null;
      }
      await loadAll();
    } catch (err) {
      error = err?.message || 'Failed to remove share';
    }
  }

  async function openSharedFolder(share) {
    error = '';
    try {
      const runtime = getVaultRuntime();
      const data = await runtime.adapter.cloudGet(`/api/cloud/shared/${encodeURIComponent(share.id)}/notes`);
      activeShare = data.share;
      sharedNotes = data.notes || [];
      activeNote = null;
    } catch (err) {
      error = err?.message || 'Failed to open shared folder';
    }
  }

  async function openSharedNote(noteSummary) {
    error = '';
    status = '';
    try {
      const runtime = getVaultRuntime();
      const data = await runtime.adapter.cloudGet(`/api/cloud/shared/${encodeURIComponent(activeShare.id)}/notes/${encodeURIComponent(noteSummary.id)}`);
      activeNote = data.note;
      editContent = data.note.content || '';
    } catch (err) {
      error = err?.message || 'Failed to open note';
    }
  }

  async function saveSharedNote() {
    if (!activeNote || savingNote) return;
    savingNote = true;
    error = '';
    status = '';
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudPut(
        `/api/cloud/shared/${encodeURIComponent(activeShare.id)}/notes/${encodeURIComponent(activeNote.id)}`,
        { content: editContent, baseVersion: activeNote.version },
      );
      activeNote = res.note;
      status = labels.saved;
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to save';
    } finally {
      savingNote = false;
    }
  }

  onMount(() => { void loadAll(); });
</script>

<div class="mx-auto flex h-full w-full max-w-4xl flex-col gap-4 overflow-y-auto px-4 py-6 lg:px-8" data-testid="shared-folders-view">
  <div class="flex items-center justify-between gap-3">
    <h1 class="flex items-center gap-2 font-serif text-3xl font-semibold text-[var(--text-primary)]">
      <Users size="24" strokeWidth="1.7" aria-hidden="true" />
      <span>{labels.title}</span>
    </h1>
    {#if activeShare}
      <Button variant="text" size="sm" on:click={() => { activeShare = null; activeNote = null; }}>
        <ArrowLeft size="14" strokeWidth="1.7" class="mr-1" />{labels.back}
      </Button>
    {/if}
  </div>

  {#if error}
    <p role="alert" class="rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">{error}</p>
  {/if}

  {#if loading}
    <div class="flex flex-1 items-center justify-center py-8"><Spinner size="md" /></div>
  {:else if activeNote}
    <div class="flex flex-1 flex-col gap-3">
      <div class="flex items-center justify-between gap-2">
        <div>
          <h2 class="font-serif text-lg font-semibold text-[var(--text-primary)]">{activeNote.name}</h2>
          <p class="text-xs text-[var(--text-tertiary)]">{activeShare.ownerEmail} / {activeShare.folderPath}</p>
        </div>
        <div class="flex items-center gap-2">
          {#if status}<span class="text-xs text-[var(--text-tertiary)]">{status}</span>{/if}
          {#if activeShare.permission === 'write'}
            <Button variant="primary" size="sm" disabled={savingNote} on:click={saveSharedNote}>{labels.save}</Button>
          {/if}
          <Button variant="secondary" size="sm" on:click={() => { activeNote = null; }}>{labels.back}</Button>
        </div>
      </div>
      <FieldControl
        bare
        as="textarea"
        readonly={activeShare.permission !== 'write' ? true : null}
        class="min-h-[24rem] flex-1 resize-none rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] p-4 font-mono text-sm leading-relaxed text-[var(--text-primary)] outline-none"
        bind:value={editContent}
      />
    </div>
  {:else if activeShare}
    <div class="space-y-2">
      <h2 class="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
        <Folder size="16" strokeWidth="1.7" /> {activeShare.folderPath}
        <span class="text-xs font-normal text-[var(--text-tertiary)]">({activeShare.ownerEmail}, {activeShare.permission})</span>
      </h2>
      {#if sharedNotes.length === 0}
        <p class="py-8 text-center text-sm text-[var(--text-tertiary)]">{labels.empty}</p>
      {:else}
        {#each sharedNotes as n (n.id)}
          <button
            type="button"
            class="flex w-full items-center justify-between rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_40%,transparent)] px-4 py-3 text-left transition hover:bg-[var(--bg-secondary)]"
            on:click={() => openSharedNote(n)}
          >
            <div>
              <p class="font-serif text-base font-semibold text-[var(--text-primary)]">{n.name}</p>
              {#if n.excerpt}<p class="mt-0.5 line-clamp-1 text-xs text-[var(--text-tertiary)]">{n.excerpt}</p>{/if}
            </div>
          </button>
        {/each}
      {/if}
    </div>
  {:else}
    <form class="grid grid-cols-1 gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_40%,transparent)] p-4 sm:grid-cols-[1fr_1.4fr_auto_auto]" on:submit|preventDefault={createShare}>
      <select class="h-9 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs text-[var(--text-primary)]" bind:value={shareFolder} aria-label={labels.folder}>
        {#each folders as f (f)}<option value={f}>{f}</option>{/each}
      </select>
      <FieldControl type="email" bind:value={shareEmail} placeholder={labels.email} aria-label={labels.email} class="h-9 text-xs" />
      <select class="h-9 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs text-[var(--text-primary)]" bind:value={sharePermission} aria-label={labels.permission}>
        <option value="read">{labels.readOnly}</option>
        <option value="write">{labels.readWrite}</option>
      </select>
      <Button variant="primary" size="sm" type="submit" disabled={busy || !shareFolder || !shareEmail}>{labels.shareBtn}</Button>
    </form>

    <section class="space-y-2">
      <h2 class="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{labels.incoming}</h2>
      {#if incoming.length === 0}
        <p class="text-xs text-[var(--text-tertiary)]">{labels.empty}</p>
      {:else}
        {#each incoming as s (s.id)}
          <div class="flex items-center justify-between rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3">
            <button type="button" class="flex min-w-0 flex-1 items-center gap-2 text-left" on:click={() => openSharedFolder(s)}>
              <Folder size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" />
              <span class="truncate text-sm font-medium text-[var(--text-primary)]">{s.folderPath}</span>
              <span class="text-xs text-[var(--text-tertiary)]">({s.ownerEmail}, {s.permission})</span>
            </button>
            <Button variant="text" size="sm" on:click={() => removeShare(s.id)}>{labels.leave}</Button>
          </div>
        {/each}
      {/if}
    </section>

    <section class="space-y-2">
      <h2 class="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{labels.outgoing}</h2>
      {#if outgoing.length === 0}
        <p class="text-xs text-[var(--text-tertiary)]">{labels.empty}</p>
      {:else}
        {#each outgoing as s (s.id)}
          <div class="flex items-center justify-between rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3">
            <div class="flex min-w-0 items-center gap-2">
              <Folder size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" />
              <span class="truncate text-sm font-medium text-[var(--text-primary)]">{s.folderPath}</span>
              <span class="text-xs text-[var(--text-tertiary)]">→ {s.targetEmail} ({s.permission})</span>
            </div>
            <Button variant="text" size="sm" on:click={() => removeShare(s.id)}>
              <Trash2 size="14" strokeWidth="1.7" class="mr-1" />{labels.revoke}
            </Button>
          </div>
        {/each}
      {/if}
    </section>
  {/if}
</div>
