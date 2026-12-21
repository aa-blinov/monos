<script>
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { Button } from '@monos/ui';
  import CloudAuthView from './CloudAuthView.svelte';
  import CloudSessionBar from './CloudSessionBar.svelte';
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

  // Injected by the entry and by tests.
  export let reload = () => window.location.reload();
  export let loadApp = () => import('../App.svelte');

  let path = typeof window !== 'undefined' ? window.location.pathname : '/';
  let bootError = null;
  let bootFailed = false;
  let appReady = false;

  // The development entry alone offers /bootstrap; read at render time so a
  // production build statically removes the route (import.meta.env.PROD).
  function authOptions() {
    return { bootstrap: !import.meta.env.PROD };
  }

  // Restores the in-memory deep link BEFORE App mounts: App's router reads the
  // address at import and at init. returnTo is never persisted and never rides
  // in a URL token.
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
      // A network or server failure is not a 401: the session stays unresolved,
      // Local is never mounted, and the auth view offers a retry.
      bootFailed = true;
      bootError = err;
    }
  }

  onMount(() => {
    configureCloudSessionReload(reload);
    // Capture the deep link once, before any navigation between auth surfaces.
    captureReturnTo(window.location.pathname, authOptions());
    boot();
    const onPopState = () => {
      if (appReady) return; // App's own router owns navigation once mounted.
      path = window.location.pathname;
      captureReturnTo(path, authOptions());
    };
    window.addEventListener('popstate', onPopState);

    // Account isolation (pre-review ruling): when the document returns to the
    // foreground, revalidate /me against the mounted session so a session that
    // changed in another tab cannot keep showing the previous account's data.
    // Only while verified — an anonymous tab has no mounted account data, and
    // revalidating there would reload-loop on every focus. The session module
    // dedupes concurrent revalidations and discards stale answers; a network
    // or server failure rethrows with the mounted state preserved and is only
    // reported here, never gated.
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
  <div class="flex h-screen flex-col bg-[var(--bg-primary)] text-[var(--text-primary)]" data-testid="cloud-root">
    <CloudSessionBar user={$cloudSession.user} verified={true} />
    <div class="flex min-h-0 flex-1 flex-col" data-testid="cloud-app-host">
      {#await loadApp()}
        <div class="flex flex-1 items-center justify-center px-4 py-8" data-testid="cloud-app-loading">
          <p class="text-sm text-[var(--text-tertiary)]">{$localizedText.cloud.loading}</p>
        </div>
      {:then appModule}
        <svelte:component this={appModule.default} embedded={true} />
      {:catch}
        <!-- The App chunk failed to load (network drop or stale deploy between
             session verification and the chunk fetch). The session stays
             verified and the bar stays mounted; the host tells the truth with
             the existing localized network error and offers the injected full
             reload. No parallel error system, no Local mount. -->
        <div class="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-8" data-testid="cloud-app-load-error">
          <p role="alert" class="text-sm text-[var(--red-text)]">{$localizedText.cloud.errors.network}</p>
          <Button variant="secondary" size="sm" on:click={reload}>{$localizedText.cloud.retry}</Button>
        </div>
      {/await}
    </div>
  </div>
{:else if $cloudSession.status === 'unverified'}
  <div class="flex h-screen flex-col bg-[var(--bg-primary)] text-[var(--text-primary)]" data-testid="cloud-root">
    <CloudSessionBar user={$cloudSession.user} verified={false} />
    <CloudAuthView {path} unverifiedUser={$cloudSession.user} on:navigate={handleNavigate} on:verified={handleVerified} />
  </div>
{:else if $cloudSession.status === 'anonymous' || bootFailed}
  <div class="flex min-h-screen flex-col bg-[var(--bg-primary)] text-[var(--text-primary)]" data-testid="cloud-root">
    <CloudAuthView
      {path}
      initialError={bootFailed ? bootError : null}
      on:navigate={handleNavigate}
      on:verified={handleVerified}
      on:retry={boot}
    />
  </div>
{:else}
  <div class="flex h-screen items-center justify-center bg-[var(--bg-primary)] text-[var(--text-primary)]" data-testid="cloud-loading">
    <p class="text-sm text-[var(--text-tertiary)]">{$localizedText.cloud.loading}</p>
  </div>
{/if}
