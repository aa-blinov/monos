<script>
  import { createEventDispatcher, onMount } from 'svelte';
  import {
    Button,
    Card,
    Link,
    Notice,
    PasswordField,
    SegmentedControl,
    Separator,
    TextField,
  } from '@monos/ui';
  import { Moon, Sun } from 'lucide-svelte';
  import { isSupportedLocale, locale, localizedText } from '../lib/strings.js';
  import { themeMode } from '../stores.js';
  import { detectDarkMode } from '../lib/app-shell.js';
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
  // Built entirely on @monos/ui primitives so the screens share Monos's warm
  // paper desk, single radius, boxed fields, password visibility/strength,
  // ranked buttons, and accessible notices.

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

  const localeChoices = [
    { value: 'en', label: 'EN' },
    { value: 'ru', label: 'RU' },
  ];

  $: isDark = detectDarkMode($themeMode);

  function onLocaleChange(event) {
    const next = event?.detail?.value;
    if (isSupportedLocale(next)) locale.set(next);
  }

  function toggleMode() {
    themeMode.set(isDark ? 'light' : 'dark');
  }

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

  const desktopBridge = typeof window !== 'undefined' && window.monosDesktop?.mode === 'cloud'
    ? window.monosDesktop
    : null;
  let serverOpen = false;
  let serverUrl = typeof window !== 'undefined' ? window.location.origin : '';
  let serverBusy = false;
  let serverError = '';

  onMount(async () => {
    if (!desktopBridge) return;
    try {
      const cfg = await desktopBridge.getConfig();
      if (cfg?.cloudUrl) serverUrl = cfg.cloudUrl;
    } catch {
      // keep window.location.origin fallback
    }
  });

  async function submitServerSwitch() {
    if (!desktopBridge || serverBusy) return;
    serverBusy = true;
    serverError = '';
    try {
      const res = await desktopBridge.switchToCloud(serverUrl);
      if (res && res.ok === false) {
        serverError = $localizedText.cloud.desktop.invalidUrl;
      }
    } catch {
      serverError = $localizedText.cloud.desktop.invalidUrl;
    } finally {
      serverBusy = false;
    }
  }

  function handleSwitchLocal() {
    void desktopBridge?.switchToLocal?.();
  }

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

<div class="safe-bottom flex min-h-full flex-1 flex-col bg-canvas text-ink">
  <div class="safe-top-4 flex items-center justify-end gap-2 px-4 pt-4 sm:px-6">
    <SegmentedControl
      options={localeChoices}
      value={$locale}
      label={$localizedText.settings.interfaceLanguage}
      size="sm"
      on:change={onLocaleChange}
    />
    <Button
      variant="quiet"
      size="sm"
      type="button"
      on:click={toggleMode}
      aria-label={isDark ? $localizedText.cloud.themeLight : $localizedText.cloud.themeDark}
    >
      <svelte:fragment slot="icon">
        {#if isDark}
          <Sun size="16" strokeWidth="1.7" aria-hidden="true" />
        {:else}
          <Moon size="16" strokeWidth="1.7" aria-hidden="true" />
        {/if}
      </svelte:fragment>
      {isDark ? $localizedText.cloud.themeLight : $localizedText.cloud.themeDark}
    </Button>
  </div>

  <div class="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-8">
    <Card padding="lg" class="space-y-6">
      {#if initialError}
        <div class="space-y-3">
          <Notice tone="danger">{cloudErrorText(initialError, $localizedText)}</Notice>
          <Button variant="secondary" size="sm" on:click={() => dispatch('retry')}>{$localizedText.cloud.retry}</Button>
        </div>
      {/if}

      {#if view === 'login'}
        <form data-testid="cloud-login-form" class="space-y-4" on:submit|preventDefault={submitLogin}>
          <h1 class="font-serif text-3xl tracking-tight text-ink">{$localizedText.cloud.login.title}</h1>
          <TextField
            id="cloud-login-email"
            type="email"
            variant="boxed"
            size="md"
            label={$localizedText.cloud.login.email}
            bind:value={email}
            disabled={busy}
            autocomplete="username"
          />
          <div class="space-y-1.5">
            <PasswordField
              id="cloud-login-password"
              variant="boxed"
              size="md"
              label={$localizedText.cloud.login.password}
              showLabel={$localizedText.cloud.showPassword}
              bind:value={password}
              disabled={busy}
              autocomplete="current-password"
            />
            <div class="flex justify-end text-xs">
              <Link href="/recovery" tone="soft" underline="hover" on:click={(e) => { e.preventDefault(); go('/recovery'); }}>{$localizedText.cloud.login.recovery}</Link>
            </div>
          </div>
          <Button variant="primary" size="md" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.login.submit}</Button>
          {#if error}
            <Notice tone="danger">{error}</Notice>
          {/if}
          <Separator />
          <nav class="flex flex-col items-start gap-2 text-xs">
            <Link href="/invite" tone="soft" underline="hover" on:click={(e) => { e.preventDefault(); go('/invite'); }}>{$localizedText.cloud.login.acceptInvite}</Link>
            <Link href="/verify" tone="soft" underline="hover" on:click={(e) => { e.preventDefault(); go('/verify'); }}>{$localizedText.cloud.login.verify}</Link>
            {#if !import.meta.env.PROD}
              <Link href="/bootstrap" tone="soft" underline="hover" on:click={(e) => { e.preventDefault(); go('/bootstrap'); }}>{$localizedText.cloud.login.bootstrapOwner}</Link>
            {/if}
          </nav>
        </form>
      {/if}

      {#if view === 'invite'}
        <form data-testid="cloud-invite-form" class="space-y-4" on:submit|preventDefault={submitInvite}>
          <h1 class="font-serif text-3xl tracking-tight text-ink">{$localizedText.cloud.inviteView.title}</h1>
          <TextField
            id="cloud-invite-code"
            variant="boxed"
            size="md"
            label={$localizedText.cloud.inviteView.code}
            bind:value={code}
            disabled={busy}
            autocomplete="off"
          />
          <PasswordField
            id="cloud-invite-password"
            variant="boxed"
            size="md"
            label={$localizedText.cloud.inviteView.password}
            showLabel={$localizedText.cloud.showPassword}
            strength
            strengthLabel={$localizedText.cloud.passwordStrength}
            strengthLabels={$localizedText.cloud.passwordStrengthLevels}
            bind:value={password}
            disabled={busy}
            autocomplete="new-password"
          />
          <Button variant="primary" size="md" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.inviteView.submit}</Button>
          {#if error}
            <Notice tone="danger">{error}</Notice>
          {/if}
          {#if notice}
            <Notice tone="success">{notice}</Notice>
          {/if}
          <Separator />
          <nav class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <Link href="/verify" tone="soft" underline="hover" on:click={(e) => { e.preventDefault(); go('/verify'); }}>{$localizedText.cloud.inviteView.toVerify}</Link>
            <Link href="/login" tone="soft" underline="hover" on:click={(e) => { e.preventDefault(); go('/login'); }}>{$localizedText.cloud.inviteView.toLogin}</Link>
          </nav>
        </form>
      {/if}

      {#if view === 'verify'}
        <div class="space-y-6">
          <h1 class="font-serif text-3xl tracking-tight text-ink">{$localizedText.cloud.verifyView.title}</h1>
          <form data-testid="cloud-verify-form" class="space-y-4" on:submit|preventDefault={submitVerify}>
            <TextField
              id="cloud-verify-code"
              variant="boxed"
              size="md"
              label={$localizedText.cloud.verifyView.code}
              bind:value={code}
              disabled={busy}
              autocomplete="off"
            />
            <Button variant="primary" size="md" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.verifyView.submit}</Button>
          </form>
          <Separator />
          <form class="space-y-4" on:submit|preventDefault={submitRequestVerification}>
            <h2 class="text-sm font-bold text-ink">{$localizedText.cloud.verifyView.requestTitle}</h2>
            <TextField
              id="cloud-verify-request-email"
              type="email"
              variant="boxed"
              size="md"
              label={$localizedText.cloud.verifyView.requestEmail}
              bind:value={email}
              disabled={busy}
              autocomplete="username"
            />
            <Button variant="secondary" size="sm" type="submit" disabled={busy} loading={busy}>{$localizedText.cloud.verifyView.requestSubmit}</Button>
          </form>
          {#if error}
            <Notice tone="danger">{error}</Notice>
          {/if}
          {#if notice}
            <Notice tone="success">{notice}</Notice>
          {/if}
          <Separator />
          <nav class="text-xs">
            <Link href="/login" tone="soft" underline="hover" on:click={(e) => { e.preventDefault(); go('/login'); }}>{$localizedText.cloud.verifyView.toLogin}</Link>
          </nav>
        </div>
      {/if}

      {#if view === 'recovery'}
        <div class="space-y-6" data-testid="cloud-recovery-form">
          <h1 class="font-serif text-3xl tracking-tight text-ink">{$localizedText.cloud.recoveryView.title}</h1>
          <form class="space-y-4" on:submit|preventDefault={submitRecoveryRequest}>
            <h2 class="text-sm font-bold text-ink">{$localizedText.cloud.recoveryView.requestTitle}</h2>
            <TextField
              id="cloud-recovery-email"
              type="email"
              variant="boxed"
              size="md"
              label={$localizedText.cloud.recoveryView.email}
              bind:value={email}
              disabled={busy}
              autocomplete="username"
            />
            <Button variant="secondary" size="sm" type="submit" disabled={busy} loading={busy}>{$localizedText.cloud.recoveryView.requestSubmit}</Button>
          </form>
          <Separator />
          <form class="space-y-4" on:submit|preventDefault={submitRecoveryConfirm}>
            <h2 class="text-sm font-bold text-ink">{$localizedText.cloud.recoveryView.confirmTitle}</h2>
            <TextField
              id="cloud-recovery-code"
              variant="boxed"
              size="md"
              label={$localizedText.cloud.recoveryView.code}
              bind:value={code}
              disabled={busy}
              autocomplete="off"
            />
            <PasswordField
              id="cloud-recovery-password"
              variant="boxed"
              size="md"
              label={$localizedText.cloud.recoveryView.password}
              showLabel={$localizedText.cloud.showPassword}
              strength
              strengthLabel={$localizedText.cloud.passwordStrength}
              strengthLabels={$localizedText.cloud.passwordStrengthLevels}
              bind:value={password}
              disabled={busy}
              autocomplete="new-password"
            />
            <Button variant="primary" size="md" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.recoveryView.confirmSubmit}</Button>
          </form>
          {#if error}
            <Notice tone="danger">{error}</Notice>
          {/if}
          {#if notice}
            <Notice tone="success">{notice}</Notice>
          {/if}
          <Separator />
          <nav class="text-xs">
            <Link href="/login" tone="soft" underline="hover" on:click={(e) => { e.preventDefault(); go('/login'); }}>{$localizedText.cloud.recoveryView.toLogin}</Link>
          </nav>
        </div>
      {/if}

      {#if !import.meta.env.PROD && view === 'bootstrap'}
        <form data-testid="cloud-bootstrap-form" class="space-y-4" on:submit|preventDefault={submitBootstrap}>
          <h1 class="font-serif text-3xl tracking-tight text-ink">{$localizedText.cloud.bootstrapView.title}</h1>
          <p class="text-xs leading-relaxed text-ink-soft">{$localizedText.cloud.bootstrapView.hint}</p>
          <TextField
            id="cloud-bootstrap-token"
            variant="boxed"
            size="md"
            label={$localizedText.cloud.bootstrapView.token}
            bind:value={token}
            disabled={busy}
            autocomplete="off"
          />
          <TextField
            id="cloud-bootstrap-email"
            type="email"
            variant="boxed"
            size="md"
            label={$localizedText.cloud.bootstrapView.email}
            bind:value={email}
            disabled={busy}
            autocomplete="username"
          />
          <PasswordField
            id="cloud-bootstrap-password"
            variant="boxed"
            size="md"
            label={$localizedText.cloud.bootstrapView.password}
            showLabel={$localizedText.cloud.showPassword}
            strength
            strengthLabel={$localizedText.cloud.passwordStrength}
            strengthLabels={$localizedText.cloud.passwordStrengthLevels}
            bind:value={password}
            disabled={busy}
            autocomplete="new-password"
          />
          <Button variant="primary" size="md" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.bootstrapView.submit}</Button>
          {#if error}
            <Notice tone="danger">{error}</Notice>
          {/if}
          <Separator />
          <nav class="text-xs">
            <Link href="/login" tone="soft" underline="hover" on:click={(e) => { e.preventDefault(); go('/login'); }}>{$localizedText.cloud.bootstrapView.toLogin}</Link>
          </nav>
        </form>
      {/if}

      {#if view === 'unverified'}
        <div data-testid="cloud-unverified" class="space-y-4">
          <h1 class="font-serif text-3xl tracking-tight text-ink">{$localizedText.cloud.unverified.title}</h1>
          <p class="text-sm leading-relaxed text-ink-soft">{$localizedText.cloud.unverified.hint(unverifiedUser?.email ?? '')}</p>
          <form class="space-y-4" on:submit|preventDefault={submitVerify}>
            <TextField
              id="cloud-unverified-code"
              variant="boxed"
              size="md"
              label={$localizedText.cloud.verifyView.code}
              bind:value={code}
              disabled={busy}
              autocomplete="off"
            />
            <Button variant="primary" size="md" type="submit" disabled={busy} loading={busy} full>{$localizedText.cloud.verifyView.submit}</Button>
          </form>
          <form on:submit|preventDefault={submitUnverifiedRequest}>
            <Button variant="secondary" size="sm" type="submit" disabled={busy} loading={busy}>{$localizedText.cloud.unverified.requestSubmit}</Button>
          </form>
          {#if error}
            <Notice tone="danger">{error}</Notice>
          {/if}
          {#if notice}
            <Notice tone="success">{notice}</Notice>
          {/if}
        </div>
      {/if}
    </Card>

    {#if desktopBridge}
      <div class="mt-4 space-y-3 text-center text-xs text-ink-soft" data-testid="cloud-desktop-footer">
        <div class="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
          <span>{$localizedText.cloud.desktop.connectedTo(typeof window !== 'undefined' ? window.location.host : serverUrl)}</span>
          <button
            type="button"
            class="underline hover:text-ink"
            on:click={() => { serverOpen = !serverOpen; serverError = ''; }}
          >
            {serverOpen ? $localizedText.cloud.desktop.cancel : $localizedText.cloud.desktop.changeServer}
          </button>
          <button
            type="button"
            class="underline hover:text-ink"
            data-testid="cloud-auth-switch-local"
            on:click={handleSwitchLocal}
          >
            {$localizedText.cloud.desktop.switchToLocal}
          </button>
        </div>

        {#if serverOpen}
          <form class="flex flex-wrap items-end gap-2 text-left" on:submit|preventDefault={submitServerSwitch}>
            <div class="min-w-48 flex-1">
              <TextField
                id="cloud-auth-server-url"
                type="url"
                variant="boxed"
                size="sm"
                label={$localizedText.cloud.desktop.serverLabel}
                placeholder={$localizedText.cloud.desktop.serverPlaceholder}
                bind:value={serverUrl}
                disabled={serverBusy}
              />
            </div>
            <Button variant="secondary" size="sm" type="submit" disabled={serverBusy} loading={serverBusy}>
              {$localizedText.cloud.desktop.connect}
            </Button>
            {#if serverError}
              <div class="w-full">
                <Notice tone="danger">{serverError}</Notice>
              </div>
            {/if}
          </form>
        {/if}
      </div>
    {/if}
  </div>
</div>
