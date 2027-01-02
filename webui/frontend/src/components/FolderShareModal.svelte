<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, Modal, Portal, Spinner } from '@monos/ui';
  import { Globe, UserPlus, Users } from 'lucide-svelte';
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
  $: labels = $localizedText.cloud.sharing;
  $: tabs = [
    { id: 'collab', label: labels.tabFolderCollab, testid: 'folder-share-tab-collab' },
    { id: 'publish', label: labels.tabPublish, testid: 'folder-share-tab-publish' },
  ];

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
      if (seq === loadFolderSeq) error = shareError(err, labels.errLoad);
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
      error = shareError(err, labels.errShareFolder);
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

  async function updateRole(event) {
    const { id, permission } = event.detail;
    if (!id || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPatch(`/api/cloud/shares/folders/${encodeURIComponent(id)}`, { permission });
      outgoing = outgoing.map((s) => (s.id === id ? { ...s, permission } : s));
      dispatch('changed');
    } catch (err) {
      error = shareError(err, labels.errUpdate);
    } finally {
      busy = false;
    }
  }

  async function removeShare(event) {
    const id = event.detail;
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/shares/folders/${encodeURIComponent(id)}`);
      await loadFolderShares();
      dispatch('changed');
    } catch (err) {
      error = shareError(err, labels.errRemoveShare);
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
      error = shareError(err, labels.errPublish);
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
      error = shareError(err, labels.errUnpublish);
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
  <Modal open={true} title={labels.folderTitle(cleanFolder)} closeLabel={labels.close} widthClass="w-[min(94vw,28rem)]" closeOnEscape={true} on:close={onClose}>
    <div class="space-y-4" data-testid="folder-share-modal">
      <ViewTabs {tabs} bind:active={tab} ariaLabel={labels.folderTitle(cleanFolder)} fullWidth={true}>
        <svelte:fragment slot="icon" let:tab={t}>
          {#if t.id === 'collab'}
            <Users size="14" strokeWidth="1.7" aria-hidden="true" />
          {:else}
            <Globe size="14" strokeWidth="1.7" aria-hidden="true" />
          {/if}
        </svelte:fragment>
      </ViewTabs>

      {#if error}
        <ErrorBanner message={error} compact={true}>
          {#if inviteCandidateEmail}
            <div class="flex justify-end">
              <Button variant="secondary" size="sm" disabled={inviting} data-testid="share-invite-fallback" class="normal-case tracking-normal font-medium" on:click={sendInviteFallback}>
                <UserPlus size="14" strokeWidth="1.7" aria-hidden="true" />
                <span>{labels.inviteFallback(inviteCandidateEmail)}</span>
              </Button>
            </div>
          {/if}
        </ErrorBanner>
      {/if}

      {#if status}
        <p role="status" class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-3 py-2 text-xs text-[var(--text-primary)]">{status}</p>
      {/if}

      {#if loading}
        <div class="flex justify-center py-6"><Spinner size="sm" /></div>
      {:else if tab === 'collab'}
        <ShareCollaboratorsSection
          collaborators={outgoing}
          bind:email={shareEmail}
          bind:permission={sharePermission}
          {busy}
          showHeading={true}
          readWriteLabel={labels.folderReadWrite}
          emailAriaLabel={labels.emailLabel}
          on:add={createShare}
          on:updateRole={updateRole}
          on:remove={removeShare}
        />
      {:else}
        <PublicLinkSection
          shared={Boolean(publicShare)}
          url={publicShare?.url || ''}
          hasPassword={Boolean(publicShare?.hasPassword)}
          expiresAt={publicShare?.expiresAt || null}
          customDomain={publicShare?.customDomain || ''}
          {copied}
          {busy}
          mode="folder"
          bind:title={pubTitle}
          bind:password={pubPassword}
          bind:expiresInDays={pubDays}
          bind:lang={pubLang}
          bind:allowCopy={pubAllowCopy}
          bind:domain={pubCustomDomain}
          bind:optionsOpen={publishOptionsOpen}
          on:create={publishSection}
          on:revoke={unpublishSection}
          on:copy={copyUrl}
        />
      {/if}
    </div>
  </Modal>
</Portal>
