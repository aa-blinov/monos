<script>
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { Button, FieldControl, IconButton, SelectField, Spinner } from '@monos/ui';
  import { ChevronRight, Copy, ExternalLink, Globe, Link2, Trash2, UserPlus, Users } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { cloudSession, invite } from '../lib/cloud/session.js';
  import { collabColorFor, collabDisplayName } from '../lib/cloud/collab-identity.js';
  import { locale } from '../lib/strings.js';

  const dispatch = createEventDispatcher();

  export let noteId = '';
  export let folderPath = '';
  export let panelClass = '';
  export let labelClass = '';
  export let focusAction;

  let tab = 'collab'; // 'collab' | 'link'
  let loading = true;
  let loadSeq = 0;
  let busy = false;
  let error = '';
  let status = '';
  let share = { shared: false };
  let collaborators = [];
  let collabEmail = '';
  let collabPermission = 'comment';
  let inviteCandidateEmail = '';
  let inviting = false;

  let password = '';
  let expiresInDays = '';
  let shareLang = 'ru';
  let copied = false;
  let copyTimer = null;
  let optionsOpen = false;

  $: isOwner = $cloudSession.user?.role === 'owner';
  $: isRu = $locale === 'ru';
  $: labels = isRu
    ? {
        title: 'Поделиться заметкой',
        tabCollab: 'Доступ',
        tabLink: 'Ссылка',
        emailPlaceholder: 'name@example.com',
        readOnly: 'Только чтение',
        commentOnly: 'Комментарии',
        readWrite: 'Чтение и запись',
        add: 'Добавить',
        inviteFallback: (e) => `Пригласить ${e}`,
        invited: (e) => `Приглашение отправлено на ${e}`,
        emptyAccess: 'Пока никому не открыта',
        revoke: 'Отозвать доступ',
        create: 'Создать ссылку',
        copy: 'Копировать',
        copied: 'Скопировано',
        open: 'Открыть',
        revokeLink: 'Удалить ссылку',
        passwordPlaceholder: 'Пароль (необязательно)',
        daysPlaceholder: 'Дней до истечения',
        langLabel: 'Язык страницы',
        protected: 'Защищена паролем',
        publishFolder: 'Опубликовать или открыть весь раздел',
        publicLinkHint: 'Создаст публичную ссылку только для чтения',
        moreOptions: 'Дополнительные параметры',
        errLoad: 'Не удалось загрузить настройки доступа',
        errAdd: 'Не удалось открыть доступ',
        errUpdate: 'Не удалось обновить права',
        errRemove: 'Не удалось отозвать доступ',
        errInvite: 'Не удалось отправить приглашение',
        errCreate: 'Не удалось создать ссылку',
        errRevoke: 'Не удалось удалить ссылку',
      }
    : {
        title: 'Share note',
        tabCollab: 'Access',
        tabLink: 'Public link',
        emailPlaceholder: 'name@example.com',
        readOnly: 'Read only',
        commentOnly: 'Can comment',
        readWrite: 'Can edit',
        add: 'Add',
        inviteFallback: (e) => `Invite ${e}`,
        invited: (e) => `Invitation sent to ${e}`,
        emptyAccess: 'Not shared with anyone yet',
        revoke: 'Revoke access',
        create: 'Create link',
        copy: 'Copy',
        copied: 'Copied',
        open: 'Open',
        revokeLink: 'Revoke link',
        passwordPlaceholder: 'Password (optional)',
        daysPlaceholder: 'Expires in days',
        langLabel: 'Page language',
        protected: 'Password protected',
        publishFolder: 'Share or publish entire section',
        publicLinkHint: 'Creates a read-only public link',
        moreOptions: 'More options',
        errLoad: 'Failed to load share state',
        errAdd: 'Failed to share note',
        errUpdate: 'Failed to update access',
        errRemove: 'Failed to remove collaborator',
        errInvite: 'Failed to send invitation',
        errCreate: 'Failed to create share link',
        errRevoke: 'Failed to revoke share link',
      };

  $: permissionOptions = [
    { value: 'write', label: labels.readWrite },
    { value: 'comment', label: labels.commentOnly },
    { value: 'read', label: labels.readOnly },
  ];

  $: fullUrl = share?.url && typeof window !== 'undefined' ? `${window.location.origin}${share.url}` : '';

  async function loadShare(id) {
    const seq = ++loadSeq;
    if (!id) {
      share = { shared: false };
      collaborators = [];
      error = '';
      loading = false;
      return;
    }
    if (collaborators.length === 0 && !share?.shared) loading = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      const [pubRes, collabRes] = await Promise.all([
        runtime.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/share`),
        runtime.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/collaborators`).catch(() => ({ collaborators: [] })),
      ]);
      if (seq !== loadSeq) return;
      share = pubRes || { shared: false };
      if (share.lang === 'en' || share.lang === 'ru') shareLang = share.lang;
      else shareLang = isRu ? 'ru' : 'en';
      collaborators = Array.isArray(collabRes?.collaborators) ? collabRes.collaborators : [];
    } catch (err) {
      if (seq === loadSeq) error = err?.body?.detail || err?.message || labels.errLoad;
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  async function addCollaborator() {
    const email = collabEmail.trim();
    if (!noteId || !email || busy) return;
    busy = true;
    error = '';
    status = '';
    inviteCandidateEmail = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(noteId)}/collaborators`, {
        email,
        permission: collabPermission,
      });
      collabEmail = '';
      await loadShare(noteId);
      dispatch('collaboratorsChanged', collaborators);
    } catch (err) {
      if (isOwner && (err?.status === 404 || err?.body?.code === 'user_not_found')) {
        inviteCandidateEmail = email;
      }
      error = err?.body?.detail || err?.message || labels.errAdd;
    } finally {
      busy = false;
    }
  }

  async function updateCollaboratorRole(shareId, permission) {
    if (!noteId || !shareId || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPatch(
        `/api/cloud/notes/${encodeURIComponent(noteId)}/collaborators/${encodeURIComponent(shareId)}`,
        { permission },
      );
      collaborators = collaborators.map((c) => (c.id === shareId ? { ...c, permission } : c));
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errUpdate;
    } finally {
      busy = false;
    }
  }

  async function removeCollaborator(shareId) {
    if (!noteId || !shareId || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(
        `/api/cloud/notes/${encodeURIComponent(noteId)}/collaborators/${encodeURIComponent(shareId)}`,
      );
      collaborators = collaborators.filter((c) => c.id !== shareId);
      dispatch('collaboratorsChanged', collaborators);
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errRemove;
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
        lang: shareLang,
      });
      password = '';
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errCreate;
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
      error = err?.body?.detail || err?.message || labels.errRevoke;
    } finally {
      busy = false;
    }
  }

  async function copyUrl() {
    if (!fullUrl) return;
    try {
      await navigator.clipboard.writeText(fullUrl);
      copied = true;
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copied = false; copyTimer = null; }, 1800);
    } catch { /* ignore */ }
  }

  onDestroy(() => {
    if (copyTimer) clearTimeout(copyTimer);
  });

  let lastLoadedNoteId = '';
  $: {
    if (noteId !== lastLoadedNoteId) {
      lastLoadedNoteId = noteId;
      tab = 'collab';
      collabEmail = '';
      inviteCandidateEmail = '';
      password = '';
      expiresInDays = '';
      optionsOpen = false;
      copied = false;
      status = '';
      error = '';
    }
    void loadShare(noteId);
  }
</script>

<div use:focusAction role="dialog" aria-label={labels.title} data-testid="property-panel" data-panel="share" class="{panelClass} max-h-[70vh] overflow-y-auto w-80 max-sm:w-auto sm:left-auto sm:right-0">
  <p class="{labelClass} flex items-center gap-1.5"><Link2 size="12" strokeWidth="1.7" class="shrink-0" aria-hidden="true" /><span>{labels.title}</span></p>

  <div class="mb-3 grid grid-cols-2 gap-1 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-1" role="tablist">
    <button
      type="button"
      role="tab"
      aria-selected={tab === 'collab'}
      data-testid="share-panel-tab-collab"
      class="inline-flex h-7 max-sm:h-10 items-center justify-center gap-1 rounded-ui px-2 text-xs font-medium normal-case tracking-normal transition {tab === 'collab' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
      on:click={() => { tab = 'collab'; }}
    >
      <Users size="12" strokeWidth="1.7" aria-hidden="true" />
      <span class="truncate">{labels.tabCollab}</span>
    </button>
    <button
      type="button"
      role="tab"
      aria-selected={tab === 'link'}
      data-testid="share-panel-tab-link"
      class="inline-flex h-7 max-sm:h-10 items-center justify-center gap-1 rounded-ui px-2 text-xs font-medium normal-case tracking-normal transition {tab === 'link' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
      on:click={() => { tab = 'link'; }}
    >
      <Globe size="12" strokeWidth="1.7" aria-hidden="true" />
      <span class="truncate">{labels.tabLink}</span>
    </button>
  </div>

  {#if loading}
    <div class="flex justify-center py-4"><Spinner size="sm" /></div>
  {:else if tab === 'collab'}
    <form class="space-y-2" on:submit|preventDefault={addCollaborator}>
      <FieldControl
        variant="boxed"
        size="sm"
        type="email"
        bind:value={collabEmail}
        placeholder={labels.emailPlaceholder}
        aria-label={labels.emailPlaceholder}
        class="w-full"
      />
      <div class="flex items-center gap-2">
        <SelectField
          variant="boxed"
          size="sm"
          bind:value={collabPermission}
          options={permissionOptions}
          class="flex-1"
        />
        <Button variant="primary" size="sm" type="submit" disabled={busy || !collabEmail.trim()} class="shrink-0 font-medium normal-case tracking-normal">
          {labels.add}
        </Button>
      </div>
    </form>

    {#if collaborators.length === 0}
      <p class="mt-3 rounded-ui border border-dashed border-[var(--border-subtle)] px-2 py-3 text-center text-xs text-[var(--text-tertiary)]">{labels.emptyAccess}</p>
    {:else}
      <div class="mt-3 divide-y divide-[var(--border-subtle)] rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)]">
        {#each collaborators as c (c.id)}
          <div class="flex items-center gap-2 px-2 py-2" data-testid="note-collaborator-row">
            <span
              class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[length:var(--text-whisper)] font-semibold text-[var(--monos-avatar-ink)]"
              style="background: {collabColorFor(c.targetEmail)};"
              aria-hidden="true"
            >{collabDisplayName(c.targetEmail).slice(0, 1).toUpperCase()}</span>
            <div class="min-w-0 flex-1 space-y-1">
              <p class="truncate text-xs font-medium text-[var(--text-primary)]">{c.targetEmail}</p>
              <select
                class="h-7 max-sm:h-10 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs leading-none text-[var(--text-secondary)]"
                value={c.permission}
                disabled={busy}
                aria-label={c.targetEmail}
                on:change={(e) => updateCollaboratorRole(c.id, e.currentTarget.value)}
              >
                <option value="write">{labels.readWrite}</option>
                <option value="comment">{labels.commentOnly}</option>
                <option value="read">{labels.readOnly}</option>
              </select>
            </div>
            <IconButton
              bare
              class="inline-flex h-7 w-7 max-sm:h-11 max-sm:w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] hover:bg-[color-mix(in_srgb,var(--red)_10%,transparent)] hover:text-[var(--red-text)]"
              label={labels.revoke}
              disabled={busy}
              on:click={() => removeCollaborator(c.id)}
            >
              <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
          </div>
        {/each}
      </div>
    {/if}
  {:else if share?.shared}
    <div class="space-y-2">
      <div class="truncate rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-2 py-1.5 font-mono text-xs text-[var(--text-primary)]">{fullUrl}</div>
      {#if share.hasPassword}
        <p class="text-xs text-[var(--text-tertiary)]">{labels.protected}</p>
      {/if}
      <div class="flex flex-wrap items-center justify-end gap-1.5">
        <Button variant="text" size="sm" disabled={busy} class="font-medium normal-case tracking-normal text-[var(--red-text)]" on:click={revokeShare}>
          <Trash2 size="12" strokeWidth="1.7" aria-hidden="true" />
          <span>{labels.revokeLink}</span>
        </Button>
        <a href={share.url} target="_blank" rel="noopener noreferrer" class="inline-flex h-8 items-center gap-1 rounded-ui px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <ExternalLink size="12" strokeWidth="1.7" aria-hidden="true" />
          <span>{labels.open}</span>
        </a>
        <Button variant="secondary" size="sm" class="font-medium normal-case tracking-normal" on:click={copyUrl}>
          <Copy size="12" strokeWidth="1.7" aria-hidden="true" />
          <span>{copied ? labels.copied : labels.copy}</span>
        </Button>
      </div>
    </div>
  {:else}
    <form class="space-y-2.5" on:submit|preventDefault={createShare}>
      <p class="text-xs leading-relaxed text-[var(--text-tertiary)]">{labels.publicLinkHint}</p>
      <div class="border-t border-[var(--border-subtle)] pt-1.5">
        <button
          type="button"
          data-testid="share-link-options-toggle"
          aria-expanded={optionsOpen}
          class="flex h-7 max-sm:min-h-11 w-full items-center justify-between gap-2 rounded-ui px-1 text-left text-xs text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
          on:click={() => { optionsOpen = !optionsOpen; }}
        >
          <span>{labels.moreOptions}</span>
          <ChevronRight size="14" strokeWidth="1.7" class="shrink-0 transition-transform {optionsOpen ? 'rotate-90' : ''}" aria-hidden="true" />
        </button>
        {#if optionsOpen}
          <div class="mt-2 space-y-2">
            <FieldControl variant="boxed" size="sm" type="password" bind:value={password} placeholder={labels.passwordPlaceholder} class="w-full" />
            <div class="grid grid-cols-2 gap-2">
              <FieldControl variant="boxed" size="sm" type="number" min="1" max="3650" bind:value={expiresInDays} placeholder={labels.daysPlaceholder} class="w-full" />
              <SelectField
                variant="boxed"
                size="sm"
                aria-label={labels.langLabel}
                bind:value={shareLang}
                options={[
                  { value: 'ru', label: 'Русский' },
                  { value: 'en', label: 'English' },
                ]}
                class="w-full"
              />
            </div>
          </div>
        {/if}
      </div>
      <div class="flex justify-end">
        <Button variant="primary" size="sm" type="submit" disabled={busy} class="h-8 max-sm:h-11 font-medium normal-case tracking-normal">{labels.create}</Button>
      </div>
    </form>
  {/if}

  {#if error}
    <div role="alert" class="mt-2 space-y-1.5 text-xs text-[var(--red-text)]">
      <p>{error}</p>
      {#if inviteCandidateEmail}
        <div class="flex justify-end">
          <Button variant="secondary" size="sm" disabled={inviting} data-testid="note-share-invite-fallback" class="font-medium normal-case tracking-normal" on:click={sendInviteFallback}>
            <UserPlus size="12" strokeWidth="1.7" aria-hidden="true" />
            <span>{labels.inviteFallback(inviteCandidateEmail)}</span>
          </Button>
        </div>
      {/if}
    </div>
  {/if}
  {#if status}
    <p role="status" class="mt-2 text-xs text-[var(--text-primary)]">{status}</p>
  {/if}

  {#if folderPath}
    <button
      type="button"
      data-testid="share-panel-publish-folder"
      class="mt-3 block w-full border-t border-[var(--border-subtle)] pt-2 max-sm:py-3 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      on:click={() => dispatch('openFolderShare', { folderPath, tab: 'publish' })}
    >{labels.publishFolder}</button>
  {/if}
</div>
