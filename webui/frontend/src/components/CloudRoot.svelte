<script>
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { Button, Card, Notice, Spinner } from '@monos/ui';
  import CloudAuthView from './CloudAuthView.svelte';
  import CloudSessionBar from './CloudSessionBar.svelte';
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

  // The Cloud root gate. It boots the session, shows the auth surfaces while
  // anonymous or unverified, and mounts App — dynamically imported, embedded
  // under the account bar — only after a verified session AND the vault
  // capability answer. No App import and no vault or Local request happens
  // before that. Logout, a 401, and an account change reload the whole document
  // through the injected function, so no previous account's state survives.

  export let reload = () => window.location.reload();
  export let loadApp = () => import('../App.svelte');

  let path = typeof window !== 'undefined' ? window.location.pathname : '/';
  let bootError = null;
  let bootFailed = false;
  let appReady = false;

  function authOptions() {
    return { bootstrap: !import.meta.env.PROD };
  }

  function applyVerified(result) {
    if (result?.status !== 'verified') return;
    const target = consumeReturnTo();
    if (target !== window.location.pathname) {
      window.history.replaceState({}, '', target);
    }
    path = target;
    appReady = true;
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
    captureReturnTo(window.location.pathname, authOptions());
    boot();
    const onPopState = () => {
      if (appReady) return;
      path = window.location.pathname;
      captureReturnTo(path, authOptions());
    };
    window.addEventListener('popstate', onPopState);

    const revalidate = () => {
      if (get(cloudSession).status !== 'verified') return;
      revalidateCloudSession().catch((err) => {
        console.error('Cloud session revalidation failed:', err);
      });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') revalidate();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', revalidate);

    return () => {
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', revalidate);
    };
  });
</script>

{#if $cloudSession.status === 'verified' && appReady}
  <div class="flex app-viewport flex-col bg-canvas text-ink" data-testid="cloud-root">
    <TitleBar title="Monos" />
    <div class="flex min-h-0 flex-1 flex-col" data-testid="cloud-app-host">
      {#await loadApp()}
        <div class="window-drag-bar window-top-row window-mobile-bar flex min-h-14 items-center justify-end">
          <CloudSessionBar user={$cloudSession.user} verified={true} showSettings={false} />
        </div>
        <div class="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-8" data-testid="cloud-app-loading">
          <Spinner size="md" />
          <p class="text-sm text-ink-soft">{$localizedText.cloud.loading}</p>
        </div>
      {:then appModule}
        <svelte:component this={appModule.default} embedded={true} />
      {:catch}
        <div class="window-drag-bar window-top-row window-mobile-bar flex min-h-14 items-center justify-end">
          <CloudSessionBar user={$cloudSession.user} verified={true} showSettings={false} />
        </div>
        <div class="flex flex-1 items-center justify-center px-4 py-8" data-testid="cloud-app-load-error">
          <Card padding="lg" class="w-full max-w-sm space-y-4">
            <Notice tone="danger">{$localizedText.cloud.errors.network}</Notice>
            <Button variant="secondary" size="sm" on:click={reload}>{$localizedText.cloud.retry}</Button>
          </Card>
        </div>
      {/await}
    </div>
  </div>
{:else if $cloudSession.status === 'unverified'}
  <div class="flex app-viewport flex-col bg-canvas text-ink" data-testid="cloud-root">
    <TitleBar />
    <div class="window-drag-bar window-top-row window-mobile-bar flex min-h-14 items-center justify-end">
      <CloudSessionBar user={$cloudSession.user} verified={false} showSettings={false} />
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
    <div class="flex flex-1 flex-col items-center justify-center gap-3">
      <Spinner size="md" />
      <p class="text-sm text-ink-soft">{$localizedText.cloud.loading}</p>
    </div>
  </div>
{/if}
