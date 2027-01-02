<script>
  import { panelSide, pop } from '../lib/motion.js';
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { Button, Spinner } from '@monos/ui';
  import { Globe, Link2, UserPlus, Users } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { cloudErrorCode, cloudSession, invite } from '../lib/cloud/session.js';
  const shareError = (err, fallback) => {
    const code = cloudErrorCode(err);
    if (code !== 'unknown' && $localizedText.cloud.errors?.[code]) return $localizedText.cloud.errors[code];
    return err?.body?.detail || err?.message || fallback;
  };
  import { locale, localizedText } from '../lib/strings.js';
  import ViewTabs from './ViewTabs.svelte';
  import ErrorBanner from './ErrorBanner.svelte';
  import ShareCollaboratorsSection from './ShareCollaboratorsSection.svelte';
  import PublicLinkSection from './PublicLinkSection.svelte';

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
  $: labels = $localizedText.cloud.sharing;
  $: tabs = [
    { id: 'collab', label: labels.tabCollab, testid: 'share-panel-tab-collab' },
    { id: 'link', label: labels.tabLink, testid: 'share-panel-tab-link' },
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
      shareLang = share.lang === 'en' || share.lang === 'ru' ? share.lang : (isRu ? 'ru' : 'en');
      collaborators = Array.isArray(collabRes?.collaborators) ? collabRes.collaborators : [];
    } catch (err) {
      if (seq === loadSeq) error = shareError(err, labels.errLoad);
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
      error = shareError(err, labels.errAdd);
    } finally {
      busy = false;
    }
  }

  async function updateCollaboratorRole(event) {
    const { id: shareId, permission } = event.detail;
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
      error = shareError(err, labels.errUpdate);
    } finally {
      busy = false;
    }
  }

  async function removeCollaborator(event) {
    const shareId = event.detail;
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
      error = shareError(err, labels.errRemove);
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
      error = shareError(err, labels.errInvite);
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
      error = shareError(err, labels.errCreate);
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
      error = shareError(err, labels.errRevoke);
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

<div in:pop={{ side: panelSide(panelClass) }} out:pop={{ side: panelSide(panelClass) }} use:focusAction role="dialog" aria-label={labels.noteTitle} data-testid="property-panel" data-panel="share" class="{panelClass} max-h-[70vh] overflow-y-auto w-80 max-sm:w-auto sm:left-auto sm:right-0">
  <p class="{labelClass} flex items-center gap-1.5"><Link2 size="12" strokeWidth="1.7" class="shrink-0" aria-hidden="true" /><span>{labels.noteTitle}</span></p>

  <div class="mb-3">
    <ViewTabs {tabs} bind:active={tab} ariaLabel={labels.noteTitle} fullWidth={true}>
      <svelte:fragment slot="icon" let:tab={t}>
        {#if t.id === 'collab'}
          <Users size="12" strokeWidth="1.7" aria-hidden="true" />
        {:else}
          <Globe size="12" strokeWidth="1.7" aria-hidden="true" />
        {/if}
      </svelte:fragment>
    </ViewTabs>
  </div>

  {#if loading}
    <div class="flex justify-center py-4"><Spinner size="sm" /></div>
  {:else if tab === 'collab'}
    <ShareCollaboratorsSection
      {collaborators}
      bind:email={collabEmail}
      bind:permission={collabPermission}
      {busy}
      compact={true}
      rowTestid="note-collaborator-row"
      on:add={addCollaborator}
      on:updateRole={updateCollaboratorRole}
      on:remove={removeCollaborator}
    />
  {:else}
    <PublicLinkSection
      shared={Boolean(share?.shared)}
      url={share?.url || ''}
      {fullUrl}
      hasPassword={Boolean(share?.hasPassword)}
      expiresAt={share?.expiresAt || null}
      {copied}
      {busy}
      mode="note"
      bind:password
      bind:expiresInDays
      bind:lang={shareLang}
      bind:optionsOpen
      on:create={createShare}
      on:revoke={revokeShare}
      on:copy={copyUrl}
    />
  {/if}

  {#if error}
    <div class="mt-2">
      <ErrorBanner message={error} compact={true}>
        {#if inviteCandidateEmail}
          <div class="flex justify-end">
            <Button variant="secondary" size="sm" disabled={inviting} data-testid="note-share-invite-fallback" class="font-medium normal-case tracking-normal" on:click={sendInviteFallback}>
              <UserPlus size="12" strokeWidth="1.7" aria-hidden="true" />
              <span>{labels.inviteFallback(inviteCandidateEmail)}</span>
            </Button>
          </div>
        {/if}
      </ErrorBanner>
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
