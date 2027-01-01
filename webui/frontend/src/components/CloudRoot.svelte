<script>
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { Button, Card, Notice } from '@monos/ui';
  import CloudSessionBar from './CloudSessionBar.svelte';
  import PageLoader from './PageLoader.svelte';
  import TitleBar from './TitleBar.svelte';
  import { dismissBootSplash, hasBootSplash } from '../lib/app-shell.js';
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
    requestPersistentStorage,
    scheduleAutoOfflineMirror,
    setCloudOffline,
  } from '../lib/cloud/offline.js';
  import { copyPathCandidates, isNoteExistsError } from '../lib/vault/conflict.js';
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
  export let loadAuthView = () => import('./CloudAuthView.svelte');

  let path = typeof window !== 'undefined' ? window.location.pathname : '/';
  let conflictBannerDismissed = false;
  let conflictsModalOpen = false;
  let syncRetryTimer = null;
  let syncRetryAttempt = 0;
  $: if ($cloudOfflineState.conflictCount === 0) {
    conflictBannerDismissed = false;
    conflictsModalOpen = false;
  }
  let bootError = null;
  let bootFailed = false;
  let appReady = false;
  let appLoadState = 'idle'; // 'idle' | 'loading' | 'loaded' | 'error'
  let loadedAppComponent = null;
  let loadedAuthComponent = null;
  let authLoadPromise = null;
  let appBootCurtainActive = false;
  let bootSplashPresent = hasBootSplash();
  let loadAppSeq = 0;

  function ensureAuthViewLoaded() {
    if (loadedAuthComponent || authLoadPromise) return;
    authLoadPromise = loadAuthView()
      .then((mod) => {
        loadedAuthComponent = mod.default;
      })
      .catch(() => {
        authLoadPromise = null;
      });
  }

  $: if ($cloudSession.status === 'anonymous' || $cloudSession.status === 'unverified' || bootFailed) {
    ensureAuthViewLoaded();
  }

  function handleAppBootCurtain(active) {
    appBootCurtainActive = Boolean(active);
  }

  async function startLoadApp() {
    const seq = ++loadAppSeq;
    appLoadState = 'loading';
    try {
      const mod = await loadApp();
      if (seq !== loadAppSeq) return;
      if (mod?.supportsExternalBootCurtain) {
        appBootCurtainActive = true;
      }
      loadedAppComponent = mod.default;
      appLoadState = 'loaded';
    } catch {
      if (seq !== loadAppSeq) return;
      appLoadState = 'error';
    }
  }

  $: if ($cloudSession.status === 'verified' && appReady) {
    if (appLoadState === 'idle') void startLoadApp();
  } else {
    loadAppSeq += 1;
    appLoadState = 'idle';
    loadedAppComponent = null;
    appBootCurtainActive = false;
  }

  $: sessionLoading = (
    $cloudSession.status !== 'verified'
    && $cloudSession.status !== 'anonymous'
    && $cloudSession.status !== 'unverified'
    && !bootFailed
  ) || ($cloudSession.status === 'verified' && !appReady)
    || (($cloudSession.status === 'anonymous' || $cloudSession.status === 'unverified' || bootFailed) && !loadedAuthComponent);
  $: appLoading = $cloudSession.status === 'verified'
    && appReady
    && (appLoadState === 'idle' || appLoadState === 'loading');
  $: showUnifiedLoader = sessionLoading || appLoading || appBootCurtainActive;
  $: unifiedLoaderTestId = appLoading ? 'cloud-app-loading' : appBootCurtainActive ? 'app-boot-loader' : 'cloud-loading';
  $: if (!showUnifiedLoader && bootSplashPresent) {
    dismissBootSplash();
    bootSplashPresent = false;
  }

  function authOptions() {
    return { bootstrap: !import.meta.env.PROD };
  }

  function currentLocationUrl() {
    return typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/';
  }

  let lastRevalidateAt = 0;

  function clearSyncRetry() {
    if (syncRetryTimer) {
      clearTimeout(syncRetryTimer);
      syncRetryTimer = null;
    }
  }

  function scheduleSyncRetry(userId) {
    clearSyncRetry();
    if (!userId || typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const delays = [15_000, 30_000, 60_000];
    const delay = delays[Math.min(syncRetryAttempt, delays.length - 1)];
    syncRetryAttempt += 1;
    syncRetryTimer = setTimeout(() => {
      syncRetryTimer = null;
      if (get(cloudOfflineState).pendingCount > 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        void syncOfflineQueueFor(userId);
      }
    }, delay);
  }

  async function syncOfflineQueueFor(userId) {
    if (!userId) return;
    clearSyncRetry();
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      const result = await flushOfflineWrites(
        userId,
        (item) => runtime.adapter.updateNote(item.noteId, {
          content: item.content,
          baseVersion: item.baseVersion,
          allowOfflineQueue: false,
        }),
        {
          createFn: async (item) => {
            const basePath = String(item.portablePath || `${item.localId}.md`).replace(/^notes\/?/, '');
            const candidates = [basePath, ...copyPathCandidates(basePath, 100)];
            for (let i = 0; i < candidates.length; i += 1) {
              try {
                const ref = await runtime.adapter.createNoteAt({
                  portablePath: candidates[i],
                  content: item.content,
                  allowOfflineQueue: false,
                  idempotencyKey: i === 0 ? `offline-create-${item.localId}` : '',
                });
                return { ref };
              } catch (err) {
                if (isNoteExistsError(err)) continue;
                throw err;
              }
            }
            throw new Error('note_exists');
          },
          onCreated: ({ localId, ref }) => {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('monos:offline-note-synced', { detail: { localId, ref } }));
            }
          },
        },
      );
      if (result.synced > 0 || result.conflicts > 0 || result.created > 0) announceNotesPulled();
      if (result.failed > 0 || result.remaining > 0) {
        scheduleSyncRetry(userId);
      } else {
        syncRetryAttempt = 0;
      }
    } catch {
      scheduleSyncRetry(userId);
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
      void requestPersistentStorage();
      void refreshPendingCount(userId);
      void listOfflineConflicts(userId).then((conflicts) => {
        if (conflicts?.length) {
          cloudOfflineState.update((state) => ({ ...state, conflictCount: Math.max(state.conflictCount, conflicts.length) }));
        }
      }).catch(() => {});
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        void syncOfflineQueueFor(userId);
        try {
          const runtime = getVaultRuntime();
          if (runtime.mode === 'cloud') scheduleAutoOfflineMirror(userId, runtime.adapter);
        } catch {
          // ignore if runtime unavailable
        }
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
      const current = get(cloudSession);
      if (current.user?.id && get(cloudOfflineState).pendingCount > 0) {
        void syncOfflineQueueFor(current.user.id);
      }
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
      syncRetryAttempt = 0;
      setCloudOffline(false);
      void syncOfflineQueue();
      revalidate();
      const current = get(cloudSession);
      if (current.status === 'verified' && current.user?.id) {
        try {
          const runtime = getVaultRuntime();
          if (runtime.mode === 'cloud') scheduleAutoOfflineMirror(current.user.id, runtime.adapter);
        } catch { /* ignore */ }
      }
    };
    const onOffline = () => {
      clearSyncRetry();
      setCloudOffline(true);
    };
    window.__monosOnOnline = onOnline;
    window.__monosOnOffline = onOffline;
    const onOpenConflicts = () => { conflictsModalOpen = true; };
    const onManualSync = () => { void syncOfflineQueue(); };
    window.addEventListener('monos:open-offline-conflicts', onOpenConflicts);
    window.addEventListener('monos:sync-offline-queue', onManualSync);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setCloudOffline(true);
    }
    if (import.meta.env.PROD) void registerCloudServiceWorker();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', revalidate);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      clearSyncRetry();
      if (window.__monosOnOnline === onOnline) delete window.__monosOnOnline;
      if (window.__monosOnOffline === onOffline) delete window.__monosOnOffline;
      window.removeEventListener('monos:open-offline-conflicts', onOpenConflicts);
      window.removeEventListener('monos:sync-offline-queue', onManualSync);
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
    <TitleBar />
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
        {#if !$cloudOfflineState.syncing && !$cloudOfflineState.offline && $cloudOfflineState.pendingCount > 0 && $cloudSession.user?.id}
          <Button variant="secondary" size="sm" type="button" class="h-6 px-2 text-xs normal-case tracking-normal font-medium" on:click={() => void syncOfflineQueueFor($cloudSession.user.id)}>
            {$localizedText.cloud.offline.syncNow}
          </Button>
        {/if}
        {#if !$cloudOfflineState.syncing && !$cloudOfflineState.offline && $cloudOfflineState.pendingCount === 0 && $cloudOfflineState.conflictCount > 0}
          <Button variant="secondary" size="sm" type="button" class="h-6 px-2 text-xs normal-case tracking-normal font-medium" on:click={() => { conflictsModalOpen = true; }}>
            {$localizedText.cloud.offline.reviewConflicts}
          </Button>
          <Button variant="quiet" size="sm" type="button" class="h-6 px-2 text-xs normal-case tracking-normal" on:click={() => { conflictBannerDismissed = true; }}>
            {$localizedText.modal.close}
          </Button>
        {/if}
      </div>
    {/if}
    {#if conflictsModalOpen && $cloudSession.user?.id}
      {#await import('./OfflineConflictsModal.svelte') then conflictsMod}
        <svelte:component
          this={conflictsMod.default}
          open={conflictsModalOpen}
          userId={$cloudSession.user.id}
          on:close={() => { conflictsModalOpen = false; }}
          on:openNote={(e) => {
            if (e.detail?.noteId) {
              window.history.pushState({}, '', `/notes/${encodeURIComponent(e.detail.noteId)}`);
              window.dispatchEvent(new PopStateEvent('popstate'));
            }
          }}
        />
      {/await}
    {/if}
    <div class="flex min-h-0 flex-1 flex-col" data-testid="cloud-app-host">
      {#if appLoading}
        <div class="pointer-events-none fixed right-0 top-0 opacity-0" aria-hidden="true" inert>
          <CloudSessionBar user={$cloudSession.user} verified={true} showSettings={false} showInbox={false} />
        </div>
      {/if}
      {#if loadedAppComponent}
        <svelte:component
          this={loadedAppComponent}
          embedded={true}
          externalBootCurtain={true}
          onBootCurtainChange={handleAppBootCurtain}
        />
      {:else if appLoadState === 'error'}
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
      {/if}
    </div>
  </div>
{:else if $cloudSession.status === 'unverified'}
  <div class="flex app-viewport flex-col bg-canvas text-ink" data-testid="cloud-root">
    <TitleBar />
    <div class="window-drag-bar window-top-row window-mobile-bar flex min-h-14 items-center justify-end">
      <CloudSessionBar user={$cloudSession.user} verified={false} showSettings={false} showInbox={false} />
    </div>
    <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {#if loadedAuthComponent}
        <svelte:component this={loadedAuthComponent} {path} unverifiedUser={$cloudSession.user} on:navigate={handleNavigate} on:verified={handleVerified} />
      {/if}
    </div>
  </div>
{:else if $cloudSession.status === 'anonymous' || bootFailed}
  <div class="flex app-viewport-min flex-col bg-canvas text-ink" data-testid="cloud-root">
    <TitleBar standalone />
    {#if loadedAuthComponent}
      <svelte:component
        this={loadedAuthComponent}
        {path}
        initialError={bootFailed ? bootError : null}
        on:navigate={handleNavigate}
        on:verified={handleVerified}
        on:retry={boot}
      />
    {/if}
  </div>
{/if}

{#if showUnifiedLoader && !bootSplashPresent}
  <div
    class="fixed inset-0 z-50 flex flex-col bg-canvas text-ink"
    data-testid={unifiedLoaderTestId === 'cloud-loading' ? 'cloud-loading' : undefined}
  >
    {#if sessionLoading}
      <TitleBar standalone />
    {/if}
    <PageLoader
      full
      immediate
      testid={unifiedLoaderTestId === 'cloud-loading' ? '' : unifiedLoaderTestId}
      label={$localizedText.cloud.loading}
    />
  </div>
{/if}
