<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl, FormField } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';
  import {
    acceptInvite,
    bootstrapOwner,
    confirmRecovery,
    login,
    requestRecovery,
    requestVerification,
    verifyEmail,
    cloudErrorText,
  } from '../lib/cloud/session.js';

  // The Cloud auth surfaces: login, invite acceptance, email verification and
  // request, recovery request and confirm, the development-only owner
  // bootstrap, and the verify-only view of a signed-in but unverified account.
  // Every request is same-origin JSON with explicit credentials; a server
  // `code` renders as a localized line, never as the raw word. Success on a
  // session-creating surface dispatches `verified` so the root gate can restore
  // the in-memory deep link before App mounts; the other surfaces show a notice.

  export let path = '/';
  export let unverifiedUser = null;
  export let initialError = null;

  const dispatch = createEventDispatcher();

  // The development entry alone offers /bootstrap. Read at render time: a
  // production build statically removes the form and its route (Vite replaces
  // import.meta.env.PROD with true and the branch is eliminated), and a test
  // can stub the flag per case.
  $: bootstrapAllowed = !import.meta.env.PROD;
  $: view = deriveView(path, unverifiedUser, bootstrapAllowed);

  function deriveView(currentPath, user, allowBootstrap) {
    if (user) return 'unverified';
    if (currentPath === '/invite') return 'invite';
    if (currentPath === '/verify') return 'verify';
    if (currentPath === '/recovery') return 'recovery';
    if (currentPath === '/bootstrap' && allowBootstrap) return 'bootstrap';
    // /login and every other anonymous path: the login surface, with the path
    // kept in memory by the root gate as the returnTo deep link.
    return 'login';
  }

  let email = '';
  let password = '';
  let code = '';
  let token = '';
  let busy = false;
  let error = '';
  let notice = '';

  // Switching surfaces clears the previous surface's input and messages.
  $: {
    view;
    email = '';
    password = '';
    code = '';
    token = '';
    busy = false;
    error = '';
    notice = '';
  }

  async function run(action, { successNotice = '', createsSession = false } = {}) {
    error = '';
    notice = '';
    busy = true;
    try {
      const result = await action();
      if (createsSession && result?.status === 'verified') {
        dispatch('verified', result);
        return;
      }
      if (successNotice) notice = successNotice;
    } catch (err) {
      error = cloudErrorText(err, $localizedText);
    } finally {
      busy = false;
    }
  }

  function submitLogin() {
    run(() => login({ email, password }), { createsSession: true });
  }

  function submitInvite() {
    run(() => acceptInvite({ code, password }), { successNotice: $localizedText.cloud.inviteView.success });
  }

  function submitVerify() {
    run(() => verifyEmail({ code }), { createsSession: true });
  }

  function submitRequestVerification() {
    run(() => requestVerification({ email }), { successNotice: $localizedText.cloud.verifyView.requestSent });
  }

  function submitUnverifiedRequest() {
    run(() => requestVerification({ email: unverifiedUser?.email }), { successNotice: $localizedText.cloud.unverified.requestSent });
  }

  function submitRecoveryRequest() {
    run(() => requestRecovery({ email }), { successNotice: $localizedText.cloud.recoveryView.requestSent });
  }

  function submitRecoveryConfirm() {
    run(() => confirmRecovery({ code, password }), { successNotice: $localizedText.cloud.recoveryView.confirmed });
  }

  function submitBootstrap() {
    run(() => bootstrapOwner({ bootstrapToken: token, email, password }), { createsSession: true });
  }

  function go(target) {
    dispatch('navigate', target);
  }
</script>

<div class="flex min-h-full flex-1 flex-col items-center justify-center bg-[var(--bg-primary)] px-4 py-8 text-[var(--text-primary)]">
  <div class="w-full max-w-sm">
    {#if initialError}
      <div class="mb-6 space-y-3">
        <p role="alert" class="text-sm text-[var(--red-text)]">{cloudErrorText(initialError, $localizedText)}</p>
        <Button variant="secondary" size="sm" on:click={() => dispatch('retry')}>{$localizedText.cloud.retry}</Button>
      </div>
    {/if}

    {#if view === 'login'}
      <form data-testid="cloud-login-form" class="space-y-4" on:submit|preventDefault={submitLogin}>
        <h1 class="font-serif text-3xl tracking-tight">{$localizedText.cloud.login.title}</h1>
        <FormField label={$localizedText.cloud.login.email} forId="cloud-login-email">
          <FieldControl id="cloud-login-email" type="email" bind:value={email} disabled={busy} autocomplete="username" class="w-full" />
        </FormField>
        <FormField label={$localizedText.cloud.login.password} forId="cloud-login-password">
          <FieldControl id="cloud-login-password" type="password" bind:value={password} disabled={busy} autocomplete="current-password" class="w-full" />
        </FormField>
        <Button variant="primary" size="lg" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.login.submit}</Button>
        {#if error}
          <p role="alert" class="text-xs text-[var(--red-text)]">{error}</p>
        {/if}
        <nav class="flex flex-col gap-2 pt-2 text-sm">
          <a href="/invite" class="text-[var(--blue)] underline underline-offset-2 hover:opacity-60" on:click|preventDefault={() => go('/invite')}>{$localizedText.cloud.login.acceptInvite}</a>
          <a href="/verify" class="text-[var(--blue)] underline underline-offset-2 hover:opacity-60" on:click|preventDefault={() => go('/verify')}>{$localizedText.cloud.login.verify}</a>
          <a href="/recovery" class="text-[var(--blue)] underline underline-offset-2 hover:opacity-60" on:click|preventDefault={() => go('/recovery')}>{$localizedText.cloud.login.recovery}</a>
          {#if !import.meta.env.PROD}
            <a href="/bootstrap" class="text-[var(--blue)] underline underline-offset-2 hover:opacity-60" on:click|preventDefault={() => go('/bootstrap')}>{$localizedText.cloud.login.bootstrapOwner}</a>
          {/if}
        </nav>
      </form>
    {/if}

    {#if view === 'invite'}
      <form data-testid="cloud-invite-form" class="space-y-4" on:submit|preventDefault={submitInvite}>
        <h1 class="font-serif text-3xl tracking-tight">{$localizedText.cloud.inviteView.title}</h1>
        <FormField label={$localizedText.cloud.inviteView.code} forId="cloud-invite-code">
          <FieldControl id="cloud-invite-code" bind:value={code} disabled={busy} autocomplete="off" class="w-full" />
        </FormField>
        <FormField label={$localizedText.cloud.inviteView.password} forId="cloud-invite-password">
          <FieldControl id="cloud-invite-password" type="password" bind:value={password} disabled={busy} autocomplete="new-password" class="w-full" />
        </FormField>
        <Button variant="primary" size="lg" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.inviteView.submit}</Button>
        {#if error}
          <p role="alert" class="text-xs text-[var(--red-text)]">{error}</p>
        {/if}
        {#if notice}
          <p role="status" class="text-xs text-[var(--text-tertiary)]">{notice}</p>
        {/if}
        <nav class="flex flex-col gap-2 pt-2 text-sm">
          <a href="/verify" class="text-[var(--blue)] underline underline-offset-2 hover:opacity-60" on:click|preventDefault={() => go('/verify')}>{$localizedText.cloud.inviteView.toVerify}</a>
          <a href="/login" class="text-[var(--blue)] underline underline-offset-2 hover:opacity-60" on:click|preventDefault={() => go('/login')}>{$localizedText.cloud.inviteView.toLogin}</a>
        </nav>
      </form>
    {/if}

    {#if view === 'verify'}
      <div class="space-y-6">
        <h1 class="font-serif text-3xl tracking-tight">{$localizedText.cloud.verifyView.title}</h1>
        <form data-testid="cloud-verify-form" class="space-y-4" on:submit|preventDefault={submitVerify}>
          <FormField label={$localizedText.cloud.verifyView.code} forId="cloud-verify-code">
            <FieldControl id="cloud-verify-code" bind:value={code} disabled={busy} autocomplete="off" class="w-full" />
          </FormField>
          <Button variant="primary" size="lg" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.verifyView.submit}</Button>
        </form>
        <form class="space-y-4" on:submit|preventDefault={submitRequestVerification}>
          <h2 class="text-sm font-bold">{$localizedText.cloud.verifyView.requestTitle}</h2>
          <FormField label={$localizedText.cloud.verifyView.requestEmail} forId="cloud-verify-request-email">
            <FieldControl id="cloud-verify-request-email" type="email" bind:value={email} disabled={busy} autocomplete="username" class="w-full" />
          </FormField>
          <Button variant="secondary" size="sm" type="submit" disabled={busy}>{$localizedText.cloud.verifyView.requestSubmit}</Button>
        </form>
        {#if error}
          <p role="alert" class="text-xs text-[var(--red-text)]">{error}</p>
        {/if}
        {#if notice}
          <p role="status" class="text-xs text-[var(--text-tertiary)]">{notice}</p>
        {/if}
        <nav class="text-sm">
          <a href="/login" class="text-[var(--blue)] underline underline-offset-2 hover:opacity-60" on:click|preventDefault={() => go('/login')}>{$localizedText.cloud.verifyView.toLogin}</a>
        </nav>
      </div>
    {/if}

    {#if view === 'recovery'}
      <div class="space-y-6" data-testid="cloud-recovery-form">
        <h1 class="font-serif text-3xl tracking-tight">{$localizedText.cloud.recoveryView.title}</h1>
        <form class="space-y-4" on:submit|preventDefault={submitRecoveryRequest}>
          <h2 class="text-sm font-bold">{$localizedText.cloud.recoveryView.requestTitle}</h2>
          <FormField label={$localizedText.cloud.recoveryView.email} forId="cloud-recovery-email">
            <FieldControl id="cloud-recovery-email" type="email" bind:value={email} disabled={busy} autocomplete="username" class="w-full" />
          </FormField>
          <Button variant="secondary" size="sm" type="submit" disabled={busy}>{$localizedText.cloud.recoveryView.requestSubmit}</Button>
        </form>
        <form class="space-y-4" on:submit|preventDefault={submitRecoveryConfirm}>
          <h2 class="text-sm font-bold">{$localizedText.cloud.recoveryView.confirmTitle}</h2>
          <FormField label={$localizedText.cloud.recoveryView.code} forId="cloud-recovery-code">
            <FieldControl id="cloud-recovery-code" bind:value={code} disabled={busy} autocomplete="off" class="w-full" />
          </FormField>
          <FormField label={$localizedText.cloud.recoveryView.password} forId="cloud-recovery-password">
            <FieldControl id="cloud-recovery-password" type="password" bind:value={password} disabled={busy} autocomplete="new-password" class="w-full" />
          </FormField>
          <Button variant="primary" size="lg" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.recoveryView.confirmSubmit}</Button>
        </form>
        {#if error}
          <p role="alert" class="text-xs text-[var(--red-text)]">{error}</p>
        {/if}
        {#if notice}
          <p role="status" class="text-xs text-[var(--text-tertiary)]">{notice}</p>
        {/if}
        <nav class="text-sm">
          <a href="/login" class="text-[var(--blue)] underline underline-offset-2 hover:opacity-60" on:click|preventDefault={() => go('/login')}>{$localizedText.cloud.recoveryView.toLogin}</a>
        </nav>
      </div>
    {/if}

    {#if !import.meta.env.PROD && view === 'bootstrap'}
      <form data-testid="cloud-bootstrap-form" class="space-y-4" on:submit|preventDefault={submitBootstrap}>
        <h1 class="font-serif text-3xl tracking-tight">{$localizedText.cloud.bootstrapView.title}</h1>
        <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.cloud.bootstrapView.hint}</p>
        <FormField label={$localizedText.cloud.bootstrapView.token} forId="cloud-bootstrap-token">
          <FieldControl id="cloud-bootstrap-token" bind:value={token} disabled={busy} autocomplete="off" class="w-full" />
        </FormField>
        <FormField label={$localizedText.cloud.bootstrapView.email} forId="cloud-bootstrap-email">
          <FieldControl id="cloud-bootstrap-email" type="email" bind:value={email} disabled={busy} autocomplete="username" class="w-full" />
        </FormField>
        <FormField label={$localizedText.cloud.bootstrapView.password} forId="cloud-bootstrap-password">
          <FieldControl id="cloud-bootstrap-password" type="password" bind:value={password} disabled={busy} autocomplete="new-password" class="w-full" />
        </FormField>
        <Button variant="primary" size="lg" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.bootstrapView.submit}</Button>
        {#if error}
          <p role="alert" class="text-xs text-[var(--red-text)]">{error}</p>
        {/if}
      </form>
    {/if}

    {#if view === 'unverified'}
      <div data-testid="cloud-unverified" class="space-y-4">
        <h1 class="font-serif text-3xl tracking-tight">{$localizedText.cloud.unverified.title}</h1>
        <p class="text-sm text-[var(--text-secondary)]">{$localizedText.cloud.unverified.hint(unverifiedUser?.email ?? '')}</p>
        <form class="space-y-4" on:submit|preventDefault={submitVerify}>
          <FormField label={$localizedText.cloud.verifyView.code} forId="cloud-unverified-code">
            <FieldControl id="cloud-unverified-code" bind:value={code} disabled={busy} autocomplete="off" class="w-full" />
          </FormField>
          <Button variant="primary" size="lg" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.verifyView.submit}</Button>
        </form>
        <form on:submit|preventDefault={submitUnverifiedRequest}>
          <Button variant="secondary" size="sm" type="submit" disabled={busy}>{$localizedText.cloud.unverified.requestSubmit}</Button>
        </form>
        {#if error}
          <p role="alert" class="text-xs text-[var(--red-text)]">{error}</p>
        {/if}
        {#if notice}
          <p role="status" class="text-xs text-[var(--text-tertiary)]">{notice}</p>
        {/if}
      </div>
    {/if}
  </div>
</div>
