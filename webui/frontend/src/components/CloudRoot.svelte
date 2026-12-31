<script>
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { Button, Card, Notice } from '@monos/ui';
  import CloudAuthView from './CloudAuthView.svelte';
  import CloudSessionBar from './CloudSessionBar.svelte';
  import PageLoader from './PageLoader.svelte';
  import TitleBar from './TitleBar.svelte';
  import { localizedText } from '../lib/strings.js';
  import {
    bootstrapCloudSession,
    captureReturnTo,
    cloudSession,
    configureCloudSessionReload,
    consumeReturnTo,
    revalidateCloudSession,
  } from '../lib/cloud/session.js';
  import {
    cloudOfflineState,
    flushOfflineWrites,
    listOfflineConflicts,
    refreshPendingCount,
    registerCloudServiceWorker,
    setCloudOffline,
  } from '../lib/cloud/offline.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { announceNotesPulled } from '../lib/note-refresh.js';

  // The Cloud root gate. It boots the session, shows the auth surfaces while
  // anonymous or unverified, and mounts App — dynamically imported, embedded
  // under the account bar — only after a verified session AND the vault
  // capability answer. No App import and no vault or Local request happens
  // before that. Logout, a 401, and an account change reload the whole document
  // through the injected function, so no previous account's state survives.

  export let reload = () => window.location.reload();
  export let loadApp = () => import('../App.svelte');

  let path = typeof window !== 'undefined' ? window.location.pathname : '/';
  let conflictBannerDismissed = false;
  $: if ($cloudOfflineState.conflictCount === 0) conflictBannerDismissed = false;
  let bootError = null;
  let bootFailed = false;
  let appReady = false;

  function authOptions() {
    return { bootstrap: !import.meta.env.PROD };
  }

  function currentLocationUrl() {
    return typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/';
  }

  let lastRevalidateAt = 0;

  async function syncOfflineQueueFor(userId) {
    if (!userId) return;
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      const result = await flushOfflineWrites(userId, (item) =>
        runtime.adapter.updateNote(item.noteId, { content: item.content, baseVersion: item.baseVersion, allowOfflineQueue: false }),
      );
      if (result.synced > 0 || result.conflicts > 0) announceNotesPulled();
    } catch {
      // retry on next online event
    }
  }

  function applyVerified(result) {
    if (result?.status !== 'verified') return;
    const target = consumeReturnTo();
    if (target !== currentLocationUrl()) {
      window.history.replaceState({}, '', target);
    }
    path = target.split(/[?#]/)[0] || '/';
    appReady = true;
    const userId = result.user?.id;
    if (userId) {
      void refreshPendingCount(userId);
      void listOfflineConflicts(userId).then((conflicts) => {
        if (conflicts?.length) {
          cloudOfflineState.update((state) => ({ ...state, conflictCount: Math.max(state.conflictCount, conflicts.length) }));
        }
      }).catch(() => {});
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        void syncOfflineQueueFor(userId);
      }
    }
  }

  function handleVerified(event) {
    applyVerified(event.detail);
  }

  function handleNavigate(event) {
    const target = event.detail;
    window.history.pushState({}, '', target);
    path = target;
  }

  async function boot() {
    bootFailed = false;
    bootError = null;
    appReady = false;
    try {
      const result = await bootstrapCloudSession();
      applyVerified(result);
    } catch (err) {
      bootFailed = true;
      bootError = err;
    }
  }

  onMount(() => {
    configureCloudSessionReload(reload);
    captureReturnTo(currentLocationUrl(), authOptions());
    boot();
    const onPopState = () => {
      if (appReady) return;
      path = window.location.pathname;
      captureReturnTo(currentLocationUrl(), authOptions());
    };
    window.addEventListener('popstate', onPopState);

    const revalidate = () => {
      if (get(cloudSession).status !== 'verified') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (lastRevalidateAt > 0 && now - lastRevalidateAt < 1000) return;
      lastRevalidateAt = now;
      revalidateCloudSession().catch((err) => {
        console.error('Cloud session revalidation failed:', err);
      });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') revalidate();
    };
    const syncOfflineQueue = async () => {
      const current = get(cloudSession);
      if (current.status !== 'verified' || !current.user?.id) return;
      await syncOfflineQueueFor(current.user.id);
    };
    const onOnline = () => {
      setCloudOffline(false);
      void syncOfflineQueue();
      revalidate();
    };
    const onOffline = () => {
      setCloudOffline(true);
    };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setCloudOffline(true);
    }
    if (import.meta.env.PROD) void registerCloudServiceWorker();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', revalidate);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', revalidate);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  });
</script>

{#if $cloudSession.status === 'verified' && appReady}
  <div class="flex app-viewport flex-col bg-canvas text-ink" data-testid="cloud-root">
    <TitleBar title="Monos" />
    {#if $cloudOfflineState.offline || $cloudOfflineState.syncing || $cloudOfflineState.pendingCount > 0 || ($cloudOfflineState.conflictCount > 0 && !conflictBannerDismissed)}
      <div
        class="flex shrink-0 items-center justify-center gap-3 border-b px-3 py-1 text-center text-xs {!$cloudOfflineState.syncing && !$cloudOfflineState.offline && $cloudOfflineState.pendingCount === 0 && $cloudOfflineState.conflictCount > 0 ? 'border-[color-mix(in_srgb,var(--yellow)_40%,transparent)] bg-[color-mix(in_srgb,var(--yellow)_12%,transparent)] text-[var(--yellow-text)]' : 'border-line bg-surface text-ink-soft'}"
        role="status"
        data-testid="cloud-offline-banner"
      >
        <span>
          {#if $cloudOfflineState.syncing}
            {$localizedText.cloud.offline.syncingNotice($cloudOfflineState.pendingCount)}
          {:else if $cloudOfflineState.offline}
            {$localizedText.cloud.offline.offlineNotice}
          {:else if $cloudOfflineState.pendingCount > 0}
            {$localizedText.cloud.offline.pendingNotice($cloudOfflineState.pendingCount)}
          {:else if $cloudOfflineState.conflictCount > 0}
            {$localizedText.cloud.offline.conflictNotice($cloudOfflineState.conflictCount)}
          {/if}
        </span>
        {#if !$cloudOfflineState.syncing && !$cloudOfflineState.offline && $cloudOfflineState.pendingCount === 0 && $cloudOfflineState.conflictCount > 0}
          <Button variant="quiet" size="sm" type="button" class="h-6 px-2 text-xs normal-case tracking-normal" on:click={() => { conflictBannerDismissed = true; }}>
            {$localizedText.modal.close}
          </Button>
        {/if}
      </div>
    {/if}
    <div class="flex min-h-0 flex-1 flex-col" data-testid="cloud-app-host">
      {#await loadApp()}
        <div class="pointer-events-none fixed right-0 top-0 opacity-0" aria-hidden="true" inert>
          <CloudSessionBar user={$cloudSession.user} verified={true} showSettings={false} showInbox={false} />
        </div>
        <PageLoader full immediate testid="cloud-app-loading" label={$localizedText.cloud.loading} />
      {:then appModule}
        <svelte:component this={appModule.default} embedded={true} />
      {:catch}
        <div class="window-drag-bar window-top-row window-mobile-bar flex min-h-14 items-center justify-end">
          <CloudSessionBar user={$cloudSession.user} verified={true} showSettings={false} showInbox={false} />
        </div>
        <div class="flex flex-1 items-center justify-center px-4 py-8" data-testid="cloud-app-load-error">
          <Card padding="lg" class="w-full max-w-sm space-y-4">
            <Notice tone="danger">{$localizedText.cloud.errors.network}</Notice>
            <div class="flex justify-end">
              <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium max-sm:w-full" on:click={reload}>{$localizedText.cloud.retry}</Button>
            </div>
          </Card>
        </div>
      {/await}
    </div>
  </div>
{:else if $cloudSession.status === 'unverified'}
  <div class="flex app-viewport flex-col bg-canvas text-ink" data-testid="cloud-root">
    <TitleBar />
    <div class="window-drag-bar window-top-row window-mobile-bar flex min-h-14 items-center justify-end">
      <CloudSessionBar user={$cloudSession.user} verified={false} showSettings={false} showInbox={false} />
    </div>
    <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <CloudAuthView {path} unverifiedUser={$cloudSession.user} on:navigate={handleNavigate} on:verified={handleVerified} />
    </div>
  </div>
{:else if $cloudSession.status === 'anonymous' || bootFailed}
  <div class="flex app-viewport-min flex-col bg-canvas text-ink" data-testid="cloud-root">
    <TitleBar standalone />
    <CloudAuthView
      {path}
      initialError={bootFailed ? bootError : null}
      on:navigate={handleNavigate}
      on:verified={handleVerified}
      on:retry={boot}
    />
  </div>
{:else}
  <div class="flex app-viewport flex-col bg-canvas text-ink" data-testid="cloud-loading">
    <TitleBar standalone />
    <PageLoader full immediate label={$localizedText.cloud.loading} />
  </div>
{/if}
