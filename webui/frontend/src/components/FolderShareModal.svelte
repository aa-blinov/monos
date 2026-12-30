<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl, Modal, Portal, Spinner } from '@monos/ui';
  import { Copy, ExternalLink, Globe, Trash2, UserPlus, Users } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { cloudSession, invite } from '../lib/cloud/session.js';
  import { locale } from '../lib/strings.js';

  export let folderPath = '';
  export let initialTab = 'collab';
  export let onClose = () => {};

  const dispatch = createEventDispatcher();

  let tab = initialTab === 'publish' ? 'publish' : 'collab';
  let loading = true;
  let busy = false;
  let error = '';
  let status = '';
  let outgoing = [];
  let publicShare = null;
  let copied = false;

  let shareEmail = '';
  let sharePermission = 'write';
  let inviteCandidateEmail = '';
  let inviting = false;

  let pubTitle = '';
  let pubPassword = '';
  let pubDays = '';
  let pubAllowCopy = true;

  $: cleanFolder = String(folderPath || '').replace(/^notes\/?/, '').replace(/\/+$/, '');
  $: isOwner = $cloudSession.user?.role === 'owner';
  $: isRu = $locale === 'ru';
  $: labels = isRu
    ? {
        title: cleanFolder ? `Доступ к разделу «${cleanFolder}»` : 'Доступ к разделу',
        close: 'Закрыть',
        tabCollab: 'Совместный доступ',
        tabPublish: 'Публичный раздел',
        emailPlaceholder: 'Email пользователя',
        readOnly: 'Только чтение',
        readWrite: 'Чтение и запись',
        shareBtn: 'Добавить',
        inviteFallback: (e) => `Пригласить ${e}`,
        invited: (e) => `Приглашение отправлено на ${e}`,
        currentAccess: 'У кого есть доступ',
        emptyAccess: 'Пока никому не открыт',
        revoke: 'Отозвать',
        publishTitle: 'Заголовок раздела (необязательно)',
        publishPassword: 'Пароль (необязательно)',
        publishDays: 'Дней до истечения',
        publishAllowCopy: 'Разрешить копировать раздел в свой Monos',
        publishBtn: 'Опубликовать раздел',
        unpublishBtn: 'Снять публикацию',
        copy: 'Копировать',
        copied: 'Скопировано',
        open: 'Открыть',
        protected: 'Под паролем',
      }
    : {
        title: cleanFolder ? `Share "${cleanFolder}"` : 'Share folder',
        close: 'Close',
        tabCollab: 'Collaborators',
        tabPublish: 'Public section',
        emailPlaceholder: 'User email',
        readOnly: 'Read only',
        readWrite: 'Read and write',
        shareBtn: 'Share',
        inviteFallback: (e) => `Invite ${e}`,
        invited: (e) => `Invitation sent to ${e}`,
        currentAccess: 'People with access',
        emptyAccess: 'Not shared with anyone yet',
        revoke: 'Revoke',
        publishTitle: 'Section title (optional)',
        publishPassword: 'Password (optional)',
        publishDays: 'Expires in days',
        publishAllowCopy: 'Allow visitors to copy into their Monos',
        publishBtn: 'Publish section',
        unpublishBtn: 'Unpublish',
        copy: 'Copy',
        copied: 'Copied',
        open: 'Open',
        protected: 'Password protected',
      };

  async function loadFolderShares() {
    if (!cleanFolder) return;
    loading = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      const [shares, pub] = await Promise.all([
        runtime.adapter.cloudGet('/api/cloud/shares/folders'),
        runtime.adapter.cloudGet('/api/cloud/shares/public-folders'),
      ]);
      outgoing = (shares?.outgoing || []).filter((s) => s.folderPath === cleanFolder);
      publicShare = (pub?.shares || []).find((s) => s.folderPath === cleanFolder) || null;
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to load shares';
    } finally {
      loading = false;
    }
  }

  let lastLoadedFolder = '';
  $: if (cleanFolder && cleanFolder !== lastLoadedFolder) {
    lastLoadedFolder = cleanFolder;
    tab = initialTab === 'publish' ? 'publish' : 'collab';
    inviteCandidateEmail = '';
    status = '';
    void loadFolderShares();
  }

  async function createShare() {
    const email = shareEmail.trim();
    if (!cleanFolder || !email || busy) return;
    busy = true;
    error = '';
    status = '';
    inviteCandidateEmail = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPost('/api/cloud/shares/folders', {
        folderPath: cleanFolder,
        email,
        permission: sharePermission,
      });
      shareEmail = '';
      await loadFolderShares();
      dispatch('changed');
    } catch (err) {
      if (isOwner && (err?.status === 404 || err?.body?.code === 'user_not_found')) {
        inviteCandidateEmail = email;
      }
      error = err?.body?.detail || err?.message || 'Failed to share folder';
    } finally {
      busy = false;
    }
  }

  async function sendInviteFallback() {
    if (!inviteCandidateEmail || inviting) return;
    inviting = true;
    error = '';
    status = '';
    try {
      await invite(inviteCandidateEmail);
      status = labels.invited(inviteCandidateEmail);
      inviteCandidateEmail = '';
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to send invitation';
    } finally {
      inviting = false;
    }
  }

  async function removeShare(id) {
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/shares/folders/${encodeURIComponent(id)}`);
      await loadFolderShares();
      dispatch('changed');
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to remove share';
    }
  }

  async function publishSection() {
    if (!cleanFolder || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      const days = Number(pubDays);
      await runtime.adapter.cloudPost('/api/cloud/shares/public-folders', {
        folderPath: cleanFolder,
        title: pubTitle.trim(),
        password: pubPassword || null,
        expiresInDays: Number.isFinite(days) && days > 0 ? days : null,
        allowCopy: pubAllowCopy,
      });
      pubTitle = '';
      pubPassword = '';
      pubDays = '';
      await loadFolderShares();
      dispatch('changed');
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to publish section';
    } finally {
      busy = false;
    }
  }

  async function unpublishSection() {
    if (!cleanFolder || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/shares/public-folders?path=${encodeURIComponent(cleanFolder)}`);
      await loadFolderShares();
      dispatch('changed');
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to unpublish section';
    } finally {
      busy = false;
    }
  }

  async function copyUrl() {
    if (!publicShare?.url) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${publicShare.url}`);
      copied = true;
      setTimeout(() => { copied = false; }, 1800);
    } catch { /* ignore */ }
  }
</script>

<Portal>
  <Modal open={true} title={labels.title} closeLabel={labels.close} widthClass="w-[min(94vw,32rem)]" closeOnEscape={true} on:close={onClose}>
    <div class="space-y-4" data-testid="folder-share-modal">
      <div class="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-2" role="tablist">
        <Button variant={tab === 'collab' ? 'secondary' : 'text'} size="sm" role="tab" aria-selected={tab === 'collab'} data-testid="folder-share-tab-collab" on:click={() => { tab = 'collab'; }}>
          <Users size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.tabCollab}
        </Button>
        <Button variant={tab === 'publish' ? 'secondary' : 'text'} size="sm" role="tab" aria-selected={tab === 'publish'} data-testid="folder-share-tab-publish" on:click={() => { tab = 'publish'; }}>
          <Globe size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.tabPublish}
        </Button>
      </div>

      {#if error}
        <div role="alert" class="space-y-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
          <p>{error}</p>
          {#if inviteCandidateEmail}
            <Button variant="secondary" size="sm" disabled={inviting} data-testid="share-invite-fallback" on:click={sendInviteFallback}>
              <UserPlus size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.inviteFallback(inviteCandidateEmail)}
            </Button>
          {/if}
        </div>
      {/if}

      {#if status}
        <p role="status" class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-3 py-2 text-xs text-[var(--text-primary)]">{status}</p>
      {/if}

      {#if loading}
        <div class="flex justify-center py-6"><Spinner size="sm" /></div>
      {:else if tab === 'collab'}
        <form class="flex flex-col gap-2 sm:flex-row" on:submit|preventDefault={createShare}>
          <FieldControl type="email" bind:value={shareEmail} placeholder={labels.emailPlaceholder} aria-label={labels.emailPlaceholder} class="h-9 flex-1 text-xs" />
          <select class="h-9 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs text-[var(--text-primary)]" bind:value={sharePermission}>
            <option value="read">{labels.readOnly}</option>
            <option value="write">{labels.readWrite}</option>
          </select>
          <Button variant="primary" size="sm" type="submit" disabled={busy || !shareEmail.trim()}>{labels.shareBtn}</Button>
        </form>

        <div class="space-y-2">
          <h3 class="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{labels.currentAccess}</h3>
          {#if outgoing.length === 0}
            <p class="text-xs text-[var(--text-tertiary)]">{labels.emptyAccess}</p>
          {:else}
            {#each outgoing as s (s.id)}
              <div class="flex items-center justify-between gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-3 py-2">
                <div class="min-w-0">
                  <p class="truncate text-xs font-medium text-[var(--text-primary)]">{s.targetEmail}</p>
                  <p class="text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{s.permission === 'write' ? labels.readWrite : labels.readOnly}</p>
                </div>
                <Button variant="text" size="sm" class="text-[var(--red-text)]" on:click={() => removeShare(s.id)}>
                  <Trash2 size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.revoke}
                </Button>
              </div>
            {/each}
          {/if}
        </div>
      {:else if publicShare}
        <div class="space-y-3 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] p-3" data-testid="folder-share-published-card">
          <div class="truncate rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 py-1.5 font-mono text-xs text-[var(--text-primary)]">
            {typeof window !== 'undefined' ? `${window.location.origin}${publicShare.url}` : publicShare.url}
          </div>
          {#if publicShare.hasPassword}
            <p class="text-xs text-[var(--text-tertiary)]">{labels.protected}</p>
          {/if}
          <div class="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" on:click={copyUrl}>
              <Copy size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{copied ? labels.copied : labels.copy}
            </Button>
            <a href={publicShare.url} target="_blank" rel="noopener noreferrer" class="inline-flex h-8 items-center rounded-ui px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
              <ExternalLink size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.open}
            </a>
            <Button variant="text" size="sm" disabled={busy} class="ml-auto text-[var(--red-text)]" on:click={unpublishSection}>
              <Trash2 size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.unpublishBtn}
            </Button>
          </div>
        </div>
      {:else}
        <form class="space-y-3" on:submit|preventDefault={publishSection}>
          <FieldControl type="text" bind:value={pubTitle} placeholder={labels.publishTitle} class="h-9 w-full text-xs" />
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <FieldControl type="password" bind:value={pubPassword} placeholder={labels.publishPassword} class="h-9 text-xs" />
            <FieldControl type="number" min="1" max="3650" bind:value={pubDays} placeholder={labels.publishDays} class="h-9 text-xs" />
          </div>
          <label class="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <input type="checkbox" bind:checked={pubAllowCopy} />
            <span>{labels.publishAllowCopy}</span>
          </label>
          <Button variant="primary" size="sm" type="submit" disabled={busy} class="w-full">{labels.publishBtn}</Button>
        </form>
      {/if}
    </div>
  </Modal>
</Portal>
