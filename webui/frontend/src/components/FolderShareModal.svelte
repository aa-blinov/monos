<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, Checkbox, FieldControl, IconButton, Modal, Portal, SelectField, Spinner } from '@monos/ui';
  import { ChevronRight, Copy, ExternalLink, Globe, Trash2, UserPlus, Users } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { cloudSession, invite } from '../lib/cloud/session.js';
  import { collabColorFor, collabDisplayName } from '../lib/cloud/collab-identity.js';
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
  let pubLang = 'ru';
  let pubCustomDomain = '';
  let publishOptionsOpen = false;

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
        commentOnly: 'Комментарии',
        readWrite: 'Чтение и запись',
        shareBtn: 'Добавить',
        inviteFallback: (e) => `Пригласить ${e}`,
        invited: (e) => `Приглашение отправлено на ${e}`,
        currentAccess: 'У кого есть доступ',
        emptyAccess: 'Пока никому не открыт',
        revoke: 'Отозвать доступ',
        publishTitle: 'Заголовок раздела (необязательно)',
        publishPassword: 'Пароль (необязательно)',
        publishDays: 'Дней до истечения',
        publishLang: 'Язык сайта',
        publishDomain: 'Свой домен (например, docs.example.com)',
        publishDomainHint: 'Укажите CNAME на monos.blinov.monster',
        publishAllowCopy: 'Разрешить копировать раздел в свой Monos',
        publishBtn: 'Опубликовать раздел',
        unpublishBtn: 'Снять публикацию',
        copy: 'Копировать',
        copied: 'Скопировано',
        open: 'Открыть',
        protected: 'Под паролем',
        moreOptions: 'Дополнительные параметры',
        errLoad: 'Не удалось загрузить настройки доступа',
        errShare: 'Не удалось открыть доступ к разделу',
        errInvite: 'Не удалось отправить приглашение',
        errUpdate: 'Не удалось обновить права',
        errRemove: 'Не удалось отозвать доступ',
        errPublish: 'Не удалось опубликовать раздел',
        errUnpublish: 'Не удалось снять публикацию',
      }
    : {
        title: cleanFolder ? `Share "${cleanFolder}"` : 'Share folder',
        close: 'Close',
        tabCollab: 'Collaborators',
        tabPublish: 'Public section',
        emailPlaceholder: 'User email',
        readOnly: 'Read only',
        commentOnly: 'Can comment',
        readWrite: 'Read and write',
        shareBtn: 'Add',
        inviteFallback: (e) => `Invite ${e}`,
        invited: (e) => `Invitation sent to ${e}`,
        currentAccess: 'People with access',
        emptyAccess: 'Not shared with anyone yet',
        revoke: 'Revoke access',
        publishTitle: 'Section title (optional)',
        publishPassword: 'Password (optional)',
        publishDays: 'Expires in days',
        publishLang: 'Site language',
        publishDomain: 'Custom domain (e.g. docs.example.com)',
        publishDomainHint: 'Point a CNAME record to monos.blinov.monster',
        publishAllowCopy: 'Allow visitors to copy into their Monos',
        publishBtn: 'Publish section',
        unpublishBtn: 'Unpublish',
        copy: 'Copy',
        copied: 'Copied',
        open: 'Open',
        protected: 'Password protected',
        moreOptions: 'More options',
        errLoad: 'Failed to load shares',
        errShare: 'Failed to share folder',
        errInvite: 'Failed to send invitation',
        errUpdate: 'Failed to update access',
        errRemove: 'Failed to remove share',
        errPublish: 'Failed to publish section',
        errUnpublish: 'Failed to unpublish section',
      };

  let loadFolderSeq = 0;

  async function loadFolderShares() {
    if (!cleanFolder) return;
    const seq = ++loadFolderSeq;
    if (outgoing.length === 0 && !publicShare) loading = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      const [shares, pub] = await Promise.all([
        runtime.adapter.cloudGet('/api/cloud/shares/folders'),
        runtime.adapter.cloudGet('/api/cloud/shares/public-folders'),
      ]);
      if (seq !== loadFolderSeq) return;
      outgoing = (shares?.outgoing || []).filter((s) => s.folderPath === cleanFolder);
      publicShare = (pub?.shares || []).find((s) => s.folderPath === cleanFolder) || null;
      if (publicShare) {
        pubLang = publicShare.lang === 'en' ? 'en' : 'ru';
        pubCustomDomain = publicShare.customDomain || '';
      } else {
        pubLang = isRu ? 'ru' : 'en';
      }
    } catch (err) {
      if (seq === loadFolderSeq) error = err?.body?.detail || err?.message || labels.errLoad;
    } finally {
      if (seq === loadFolderSeq) loading = false;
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
      error = err?.body?.detail || err?.message || labels.errShare;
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
      await invite({ email: inviteCandidateEmail });
      status = labels.invited(inviteCandidateEmail);
      inviteCandidateEmail = '';
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errInvite;
    } finally {
      inviting = false;
    }
  }

  async function updateRole(id, permission) {
    if (!id || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPatch(`/api/cloud/shares/folders/${encodeURIComponent(id)}`, { permission });
      outgoing = outgoing.map((s) => (s.id === id ? { ...s, permission } : s));
      dispatch('changed');
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errUpdate;
    } finally {
      busy = false;
    }
  }

  async function removeShare(id) {
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/shares/folders/${encodeURIComponent(id)}`);
      await loadFolderShares();
      dispatch('changed');
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errRemove;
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
        lang: pubLang,
        customDomain: pubCustomDomain.trim() || null,
      });
      pubTitle = '';
      pubPassword = '';
      pubDays = '';
      pubCustomDomain = '';
      await loadFolderShares();
      dispatch('changed');
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errPublish;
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
      error = err?.body?.detail || err?.message || labels.errUnpublish;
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
  <Modal open={true} title={labels.title} closeLabel={labels.close} widthClass="w-[min(94vw,28rem)]" closeOnEscape={true} on:close={onClose}>
    <div class="space-y-4" data-testid="folder-share-modal">
      <div class="grid grid-cols-2 gap-1 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-1" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'collab'}
          data-testid="folder-share-tab-collab"
          class="inline-flex h-8 max-sm:min-h-11 items-center justify-center gap-1.5 rounded-ui px-3 text-xs font-medium normal-case tracking-normal transition {tab === 'collab' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => { tab = 'collab'; }}
        >
          <Users size="14" strokeWidth="1.7" aria-hidden="true" />
          <span class="truncate">{labels.tabCollab}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'publish'}
          data-testid="folder-share-tab-publish"
          class="inline-flex h-8 max-sm:min-h-11 items-center justify-center gap-1.5 rounded-ui px-3 text-xs font-medium normal-case tracking-normal transition {tab === 'publish' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => { tab = 'publish'; }}
        >
          <Globe size="14" strokeWidth="1.7" aria-hidden="true" />
          <span class="truncate">{labels.tabPublish}</span>
        </button>
      </div>

      {#if error}
        <div role="alert" class="space-y-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
          <p>{error}</p>
          {#if inviteCandidateEmail}
            <div class="flex justify-end">
              <Button variant="secondary" size="sm" disabled={inviting} data-testid="share-invite-fallback" class="normal-case tracking-normal font-medium" on:click={sendInviteFallback}>
                <UserPlus size="14" strokeWidth="1.7" aria-hidden="true" />
                <span>{labels.inviteFallback(inviteCandidateEmail)}</span>
              </Button>
            </div>
          {/if}
        </div>
      {/if}

      {#if status}
        <p role="status" class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-3 py-2 text-xs text-[var(--text-primary)]">{status}</p>
      {/if}

      {#if loading}
        <div class="flex justify-center py-6"><Spinner size="sm" /></div>
      {:else if tab === 'collab'}
        <form class="space-y-2" on:submit|preventDefault={createShare}>
          <FieldControl
            variant="boxed"
            size="sm"
            type="email"
            bind:value={shareEmail}
            placeholder="name@example.com"
            aria-label={labels.emailPlaceholder}
            class="w-full"
          />
          <div class="flex items-center gap-2">
            <SelectField
              variant="boxed"
              size="sm"
              bind:value={sharePermission}
              options={[
                { value: 'write', label: labels.readWrite },
                { value: 'comment', label: labels.commentOnly },
                { value: 'read', label: labels.readOnly },
              ]}
              class="flex-1"
            />
            <Button
              variant="primary"
              size="sm"
              type="submit"
              disabled={busy || !shareEmail.trim()}
              class="h-7 shrink-0 px-3 text-xs font-medium normal-case tracking-normal"
            >{labels.shareBtn}</Button>
          </div>
        </form>

        <div class="space-y-2 pt-1">
          <h3 class="text-xs font-medium text-[var(--text-secondary)]">{labels.currentAccess}</h3>
          {#if outgoing.length === 0}
            <p class="rounded-ui border border-dashed border-[var(--border-subtle)] px-3 py-4 text-center text-xs text-[var(--text-tertiary)]">{labels.emptyAccess}</p>
          {:else}
            <div class="divide-y divide-[var(--border-subtle)] rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)]">
              {#each outgoing as s (s.id)}
                <div class="flex items-center gap-3 px-3 py-2.5">
                  <span
                    class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-[var(--monos-avatar-ink)]"
                    style="background: {collabColorFor(s.targetEmail)};"
                    aria-hidden="true"
                  >{collabDisplayName(s.targetEmail).slice(0, 1).toUpperCase()}</span>
                  <div class="min-w-0 flex-1 space-y-1">
                    <p class="truncate text-sm font-medium text-[var(--text-primary)]">{s.targetEmail}</p>
                    <select
                      class="h-7 max-sm:h-10 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs text-[var(--text-secondary)]"
                      value={s.permission}
                      disabled={busy}
                      aria-label={s.targetEmail}
                      on:change={(e) => updateRole(s.id, e.currentTarget.value)}
                    >
                      <option value="write">{labels.readWrite}</option>
                      <option value="comment">{labels.commentOnly}</option>
                      <option value="read">{labels.readOnly}</option>
                    </select>
                  </div>
                  <IconButton
                    bare
                    class="inline-flex h-8 w-8 max-sm:h-11 max-sm:w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] transition hover:bg-[color-mix(in_srgb,var(--red)_10%,transparent)] hover:text-[var(--red-text)]"
                    label={labels.revoke}
                    on:click={() => removeShare(s.id)}
                  >
                    <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />
                  </IconButton>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {:else if publicShare}
        <div class="space-y-3 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] p-3" data-testid="folder-share-published-card">
          <div class="truncate rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]">
            {typeof window !== 'undefined' ? `${window.location.origin}${publicShare.url}` : publicShare.url}
          </div>
          {#if publicShare.hasPassword || publicShare.customDomain}
            <p class="text-xs text-[var(--text-tertiary)]">
              {#if publicShare.customDomain}{publicShare.customDomain}{/if}{#if publicShare.customDomain && publicShare.hasPassword}, {/if}{#if publicShare.hasPassword}{labels.protected}{/if}
            </p>
          {/if}
          <div class="flex flex-wrap items-center justify-end gap-2">
            <Button variant="text" size="sm" disabled={busy} class="font-medium normal-case tracking-normal text-[var(--red-text)]" on:click={unpublishSection}>
              <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />
              <span>{labels.unpublishBtn}</span>
            </Button>
            <a href={publicShare.url} target="_blank" rel="noopener noreferrer" class="inline-flex h-8 items-center gap-1.5 rounded-ui px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]">
              <ExternalLink size="14" strokeWidth="1.7" aria-hidden="true" />
              <span>{labels.open}</span>
            </a>
            <Button variant="secondary" size="sm" class="font-medium normal-case tracking-normal" on:click={copyUrl}>
              <Copy size="14" strokeWidth="1.7" aria-hidden="true" />
              <span>{copied ? labels.copied : labels.copy}</span>
            </Button>
          </div>
        </div>
      {:else}
        <form class="space-y-3" on:submit|preventDefault={publishSection}>
          <FieldControl variant="boxed" size="sm" type="text" bind:value={pubTitle} placeholder={labels.publishTitle} class="w-full" />
          <div class="border-t border-[var(--border-subtle)] pt-1.5">
            <button
              type="button"
              data-testid="folder-publish-options-toggle"
              aria-expanded={publishOptionsOpen}
              class="flex h-7 max-sm:min-h-11 w-full items-center justify-between gap-2 rounded-ui px-1 text-left text-xs text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
              on:click={() => { publishOptionsOpen = !publishOptionsOpen; }}
            >
              <span>{labels.moreOptions}</span>
              <ChevronRight size="14" strokeWidth="1.7" class="shrink-0 transition-transform {publishOptionsOpen ? 'rotate-90' : ''}" aria-hidden="true" />
            </button>
            {#if publishOptionsOpen}
              <div class="mt-2 space-y-2.5">
                <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <FieldControl variant="boxed" size="sm" type="password" bind:value={pubPassword} placeholder={labels.publishPassword} class="w-full" />
                  <FieldControl variant="boxed" size="sm" type="number" min="1" max="3650" bind:value={pubDays} placeholder={labels.publishDays} class="w-full" />
                </div>
                <SelectField
                  variant="boxed"
                  size="sm"
                  aria-label={labels.publishLang}
                  bind:value={pubLang}
                  options={[
                    { value: 'ru', label: 'Русский' },
                    { value: 'en', label: 'English' },
                  ]}
                  class="w-full"
                />
                <div class="space-y-1">
                  <FieldControl variant="boxed" size="sm" type="text" bind:value={pubCustomDomain} placeholder={labels.publishDomain} class="w-full" data-testid="folder-publish-domain" />
                  <p class="text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{labels.publishDomainHint}</p>
                </div>
                <div class="flex min-h-7 max-sm:min-h-11 items-center">
                  <Checkbox bind:checked={pubAllowCopy}>{labels.publishAllowCopy}</Checkbox>
                </div>
              </div>
            {/if}
          </div>
          <div class="flex justify-end">
            <Button variant="primary" size="sm" type="submit" disabled={busy} class="h-8 max-sm:h-11 font-medium normal-case tracking-normal">{labels.publishBtn}</Button>
          </div>
        </form>
      {/if}
    </div>
  </Modal>
</Portal>
