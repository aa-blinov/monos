<script>
  import { collapse } from '../lib/motion.js';
  import { createEventDispatcher, onMount, tick } from 'svelte';
  import {
    Button,
    Card,
    Link,
    Notice,
    PasswordField,
    Separator,
    TextField,
  } from '@monos/ui';
  import { Moon, Sun, KeyRound, ShieldCheck } from 'lucide-svelte';
  import { isSupportedLocale, locale, localizedText } from '../lib/strings.js';
  import { themeMode } from '../stores.js';
  import { detectDarkMode } from '../lib/app-shell.js';
  import { isWebAuthnSupported, requestPasskeyLoginAssertion } from '../lib/cloud/webauthn.js';
  import {
    acceptInvite,
    bootstrapOwner,
    completePasskeyLogin,
    confirmRecovery,
    login,
    requestRecovery,
    requestVerification,
    verifyEmail,
    verifyMfaLogin,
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

  let systemDark = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-color-scheme: dark)')?.matches);
  $: isDark = $themeMode === 'system' ? systemDark : detectDarkMode($themeMode);

  function setLocale(next) {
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
  let busyAction = '';
  let error = '';
  let notice = '';
  let verifyError = '';
  let verifyNotice = '';
  let requestError = '';
  let requestNotice = '';
  let recoveryRequestError = '';
  let recoveryRequestNotice = '';
  let recoveryConfirmError = '';
  let recoveryConfirmNotice = '';
  let mfaChallengeToken = '';
  let mfaCode = '';
  const passkeySupported = isWebAuthnSupported();

  const desktopBridge = typeof window !== 'undefined' && window.monosDesktop?.mode === 'cloud'
    ? window.monosDesktop
    : null;
  let serverOpen = false;
  let serverUrl = typeof window !== 'undefined' ? window.location.origin : '';
  let serverBusy = false;
  let serverError = '';

  async function focusLoginEmail() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia('(min-width: 640px)').matches) return;
    await tick();
    const input = document.getElementById('cloud-login-email');
    if (input && document.activeElement === document.body) input.focus();
  }

  onMount(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : null;
    const onScheme = (e) => { systemDark = Boolean(e?.matches); };
    if (mq) {
      systemDark = Boolean(mq.matches);
      mq.addEventListener?.('change', onScheme);
    }
    if (desktopBridge) {
      void desktopBridge.getConfig()
        .then((cfg) => { if (cfg?.cloudUrl) serverUrl = cfg.cloudUrl; })
        .catch(() => { /* keep window.location.origin fallback */ });
    }
    if (view === 'login') void focusLoginEmail();
    return () => { mq?.removeEventListener?.('change', onScheme); };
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

  function consumeQueryCode() {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    const fromQuery = (params.get('code') || '').trim();
    if (fromQuery) {
      params.delete('code');
      const rest = params.toString();
      window.history.replaceState({}, '', rest ? `${window.location.pathname}?${rest}` : window.location.pathname);
    }
    return fromQuery;
  }

  // Switching surfaces clears the previous surface's input and messages,
  // while pre-filling one-time codes arriving via email links (?code=...).
  $: {
    view;
    email = '';
    password = '';
    code = (view === 'invite' || view === 'verify' || view === 'recovery') ? consumeQueryCode() : '';
    token = '';
    busy = false;
    busyAction = '';
    error = '';
    notice = '';
    verifyError = '';
    verifyNotice = '';
    requestError = '';
    requestNotice = '';
    recoveryRequestError = '';
    recoveryRequestNotice = '';
    recoveryConfirmError = '';
    recoveryConfirmNotice = '';
    mfaChallengeToken = '';
    mfaCode = '';
    if (view === 'login') void focusLoginEmail();
  }

  async function run(action, {
    actionKey = 'default',
    successNotice = '',
    createsSession = false,
    onError = (msg) => { error = msg; },
    onNotice = (msg) => { notice = msg; },
  } = {}) {
    onError('');
    onNotice('');
    busy = true;
    busyAction = actionKey;
    try {
      const result = await action();
      if (createsSession && result?.status === 'verified') {
        dispatch('verified', result);
        return;
      }
      if (successNotice) onNotice(successNotice);
    } catch (err) {
      onError(cloudErrorText(err, $localizedText));
    } finally {
      busy = false;
      busyAction = '';
    }
  }

  async function submitLogin() {
    error = '';
    notice = '';
    busy = true;
    busyAction = 'login';
    try {
      const result = await login({ email, password });
      if (result?.status === 'mfa_required' && result.challengeToken) {
        mfaChallengeToken = result.challengeToken;
        mfaCode = '';
        return;
      }
      if (result?.status === 'verified') {
        dispatch('verified', result);
      }
    } catch (err) {
      error = cloudErrorText(err, $localizedText);
    } finally {
      busy = false;
      busyAction = '';
    }
  }

  function submitMfa() {
    run(() => verifyMfaLogin({ challengeToken: mfaChallengeToken, code: mfaCode }), {
      actionKey: 'mfa',
      createsSession: true,
    });
  }

  function submitPasskeyLogin() {
    run(async () => {
      const answer = await requestPasskeyLoginAssertion();
      return completePasskeyLogin(answer);
    }, { actionKey: 'passkey', createsSession: true });
  }

  function submitInvite() {
    run(() => acceptInvite({ code, password }), {
      actionKey: 'invite',
      createsSession: true,
      successNotice: $localizedText.cloud.inviteView.success,
    });
  }

  function submitVerify() {
    requestError = '';
    requestNotice = '';
    run(() => verifyEmail({ code }), {
      actionKey: 'verify',
      createsSession: true,
      onError: (msg) => { if (view === 'unverified') error = msg; else verifyError = msg; },
      onNotice: (msg) => { if (view === 'unverified') notice = msg; else verifyNotice = msg; },
    });
  }

  function submitRequestVerification() {
    verifyError = '';
    verifyNotice = '';
    run(() => requestVerification({ email }), {
      actionKey: 'request-verify',
      successNotice: $localizedText.cloud.verifyView.requestSent,
      onError: (msg) => { requestError = msg; },
      onNotice: (msg) => { requestNotice = msg; },
    });
  }

  function submitUnverifiedRequest() {
    run(() => requestVerification({ email: unverifiedUser?.email }), {
      actionKey: 'unverified-resend',
      successNotice: $localizedText.cloud.unverified.requestSent,
    });
  }

  function submitRecoveryRequest() {
    recoveryConfirmError = '';
    recoveryConfirmNotice = '';
    run(() => requestRecovery({ email }), {
      actionKey: 'recovery-request',
      successNotice: $localizedText.cloud.recoveryView.requestSent,
      onError: (msg) => { recoveryRequestError = msg; },
      onNotice: (msg) => { recoveryRequestNotice = msg; },
    });
  }

  function submitRecoveryConfirm() {
    recoveryRequestError = '';
    recoveryRequestNotice = '';
    run(() => confirmRecovery({ code, password }), {
      actionKey: 'recovery-confirm',
      successNotice: $localizedText.cloud.recoveryView.confirmed,
      onError: (msg) => { recoveryConfirmError = msg; },
      onNotice: (msg) => { recoveryConfirmNotice = msg; },
    });
  }

  function submitBootstrap() {
    run(() => bootstrapOwner({ bootstrapToken: token, email, password }), { actionKey: 'bootstrap', createsSession: true });
  }

  function go(target) {
    dispatch('navigate', target);
  }
</script>

<div class="flex min-h-full flex-1 flex-col bg-canvas text-ink">
  <div class="{unverifiedUser ? 'py-4 sm:py-8' : 'safe-auth-shell'} monos-calm mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-6 sm:px-4" data-testid="cloud-auth-column">
    <div class="mb-6 flex items-center justify-between gap-3 sm:mb-4" data-testid="cloud-auth-header">
      <div class="flex items-center gap-3">
        <img src={isDark ? '/brand-mark-dark.png?v=4' : '/brand-mark.png?v=4'} width="40" height="40" decoding="async" alt="" data-testid="cloud-auth-brand-mark" class="h-9 w-9 shrink-0 object-contain sm:h-10 sm:w-10" aria-hidden="true" />
        <span class="font-serif text-2xl font-semibold tracking-tight text-ink">Monos</span>
      </div>
      <div class="inline-flex items-center rounded-ui border border-line bg-surface p-0.5" data-testid="cloud-auth-controls">
        <div class="inline-flex items-center" role="group" aria-label={$localizedText.settings.interfaceLanguage}>
          {#each localeChoices as choice (choice.value)}
            <button
              type="button"
              aria-pressed={$locale === choice.value}
              on:click={() => setLocale(choice.value)}
              class="inline-flex h-7 min-w-8 items-center justify-center rounded-ui px-2 text-xs tracking-[0.12em] transition max-sm:h-11 max-sm:min-w-11 {$locale === choice.value ? 'ui-selected font-bold text-ink' : 'text-ink-soft hover:text-ink'}"
            >
              {choice.label}
            </button>
          {/each}
        </div>
        <span class="mx-1 h-4 w-px bg-line" aria-hidden="true"></span>
        <button
          type="button"
          data-testid="cloud-auth-theme-toggle"
          on:click={toggleMode}
          aria-label={isDark ? $localizedText.cloud.themeLight : $localizedText.cloud.themeDark}
          title={isDark ? $localizedText.cloud.themeLight : $localizedText.cloud.themeDark}
          class="inline-flex h-7 w-7 items-center justify-center rounded-ui text-ink-soft transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-ink max-sm:h-11 max-sm:w-11"
        >
          {#if isDark}
            <Sun size="16" strokeWidth="1.7" aria-hidden="true" />
          {:else}
            <Moon size="16" strokeWidth="1.7" aria-hidden="true" />
          {/if}
        </button>
      </div>
    </div>

    <Card padding="none" bare class="monos-auth-fields motion-pages flex flex-col gap-6 rounded-ui sm:border sm:border-[var(--monos-card-border)] sm:bg-[var(--monos-card-bg)] sm:p-6 sm:[box-shadow:var(--monos-card-shadow)]">
      {#if initialError}
        <div class="space-y-3">
          <Notice tone="danger">{cloudErrorText(initialError, $localizedText)}</Notice>
          <div class="flex justify-end">
            <Button variant="secondary" size="sm" class="font-medium normal-case tracking-normal max-sm:min-h-11 max-sm:w-full" on:click={() => dispatch('retry')}>{$localizedText.cloud.retry}</Button>
          </div>
        </div>
      {/if}

      {#if view === 'login'}
        {#if mfaChallengeToken}
          <form data-testid="cloud-mfa-form" class="flex flex-col gap-6" on:submit|preventDefault={submitMfa}>
            <div class="space-y-4">
              <div class="space-y-1.5">
                <div class="flex items-center gap-2 text-ink">
                  <ShieldCheck size="20" strokeWidth="1.7" aria-hidden="true" />
                  <h1 class="font-serif text-3xl tracking-tight text-ink">{$locale === 'ru' ? 'Двухфакторная проверка' : 'Two-factor check'}</h1>
                </div>
                <p class="text-xs text-ink-soft">{$locale === 'ru' ? 'Введите 6-значный код из приложения или резервный код' : 'Enter a 6-digit authenticator code or a recovery code'}</p>
              </div>
              <TextField
                id="cloud-mfa-code"
                variant="boxed"
                size="md"
                label={$locale === 'ru' ? 'Код подтверждения' : 'Verification code'}
                placeholder="123456"
                bind:value={mfaCode}
                disabled={busy}
                autocomplete="one-time-code"
              />
              {#if error}
                <Notice tone="danger">{error}</Notice>
              {/if}
            </div>
            <div class="flex flex-col gap-2">
              <Button variant="primary" size="md" type="submit" disabled={busy || !mfaCode.trim()} loading={busyAction === 'mfa'} full class="monos-cta font-semibold normal-case tracking-normal max-sm:min-h-11">{$locale === 'ru' ? 'Подтвердить' : 'Verify'}</Button>
              <Button variant="quiet" size="sm" type="button" disabled={busy} full class="normal-case tracking-normal max-sm:min-h-11" on:click={() => { mfaChallengeToken = ''; mfaCode = ''; error = ''; }}>{$locale === 'ru' ? 'Назад ко входу' : 'Back to sign in'}</Button>
            </div>
          </form>
        {:else}
        <form data-testid="cloud-login-form" class="flex flex-col gap-6" on:submit|preventDefault={submitLogin}>
          <div class="space-y-4">
            <div class="space-y-1.5">
              <h1 class="font-serif text-3xl tracking-tight text-ink">{$localizedText.cloud.login.title}</h1>
              <p class="text-xs text-ink-soft" data-testid="cloud-login-invite-hint">{$localizedText.cloud.login.inviteOnlyHint}</p>
            </div>
            <TextField
              id="cloud-login-email"
              type="email"
              variant="boxed"
              size="md"
              label={$localizedText.cloud.login.email}
              placeholder={$localizedText.cloud.login.emailPlaceholder}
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
                <Link href="/recovery" tone="soft" underline="hover" class="inline-flex items-center max-sm:min-h-10" on:click={(e) => { e.preventDefault(); go('/recovery'); }}>{$localizedText.cloud.login.recovery}</Link>
              </div>
            </div>
            {#if error}
              <Notice tone="danger">{error}</Notice>
            {/if}
          </div>
          <div class="flex flex-col gap-3" data-testid="cloud-login-actions">
            <Button variant="primary" size="md" type="submit" disabled={busy} loading={busyAction === 'login'} full class="monos-cta font-semibold normal-case tracking-normal max-sm:min-h-11">{$localizedText.cloud.login.submit}</Button>
            {#if passkeySupported}
              <Button variant="secondary" size="md" type="button" data-testid="cloud-passkey-login" disabled={busy} loading={busyAction === 'passkey'} full class="font-medium normal-case tracking-normal max-sm:min-h-11" on:click={submitPasskeyLogin}>
                <KeyRound size="16" strokeWidth="1.7" aria-hidden="true" />
                <span>{$locale === 'ru' ? 'Войти по Passkey' : 'Sign in with Passkey'}</span>
              </Button>
            {/if}
            <Separator />
            <nav class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs">
              <Link href="/invite" tone="soft" underline="hover" class="inline-flex items-center max-sm:min-h-10" on:click={(e) => { e.preventDefault(); go('/invite'); }}>{$localizedText.cloud.login.acceptInvite}</Link>
              {#if !import.meta.env.PROD}
                <Link href="/bootstrap" tone="soft" underline="hover" class="inline-flex items-center max-sm:min-h-10" on:click={(e) => { e.preventDefault(); go('/bootstrap'); }}>{$localizedText.cloud.login.bootstrapOwner}</Link>
              {/if}
            </nav>
          </div>
        </form>
        {/if}
      {/if}

      {#if view === 'invite'}
        <form data-testid="cloud-invite-form" class="flex flex-1 flex-col gap-6 sm:flex-none" on:submit|preventDefault={submitInvite}>
          <div class="space-y-4">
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
            {#if error}
              <Notice tone="danger">{error}</Notice>
            {/if}
            {#if notice}
              <Notice tone="success">{notice}</Notice>
            {/if}
          </div>
          <div class="mt-auto flex flex-col gap-3 pt-6 sm:mt-0 sm:pt-0">
            <nav class="flex justify-end text-xs sm:justify-start">
              <Link href="/login" tone="soft" underline="hover" class="inline-flex items-center max-sm:min-h-11 max-sm:text-sm" on:click={(e) => { e.preventDefault(); go('/login'); }}>{$localizedText.cloud.inviteView.toLogin}</Link>
            </nav>
            <Separator />
            <Button variant="primary" size="md" type="submit" disabled={busy} loading={busy} full class="monos-cta font-semibold normal-case tracking-normal max-sm:min-h-11">{$localizedText.cloud.inviteView.submit}</Button>
          </div>
        </form>
      {/if}

      {#if view === 'verify'}
        <div class="flex flex-1 flex-col gap-6 sm:flex-none">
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
            {#if verifyError}
              <Notice tone="danger">{verifyError}</Notice>
            {/if}
            {#if verifyNotice}
              <Notice tone="success">{verifyNotice}</Notice>
            {/if}
            <Button variant="primary" size="md" type="submit" disabled={busy} loading={busyAction === 'verify'} full class="monos-cta font-semibold normal-case tracking-normal max-sm:min-h-11">{$localizedText.cloud.verifyView.submit}</Button>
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
            {#if requestError}
              <Notice tone="danger">{requestError}</Notice>
            {/if}
            {#if requestNotice}
              <Notice tone="success">{requestNotice}</Notice>
            {/if}
            <div class="flex justify-end">
              <Button variant="secondary" size="sm" type="submit" disabled={busy} loading={busyAction === 'request-verify'} class="font-medium normal-case tracking-normal max-sm:min-h-11 max-sm:w-full">{$localizedText.cloud.verifyView.requestSubmit}</Button>
            </div>
          </form>
          <div class="mt-auto flex flex-col gap-3 pt-4 sm:mt-0 sm:pt-0">
            <Separator />
            <nav class="flex justify-end text-xs sm:justify-start">
              <Link href="/login" tone="soft" underline="hover" class="inline-flex items-center max-sm:min-h-11 max-sm:text-sm" on:click={(e) => { e.preventDefault(); go('/login'); }}>{$localizedText.cloud.verifyView.toLogin}</Link>
            </nav>
          </div>
        </div>
      {/if}

      {#if view === 'recovery'}
        <div class="flex flex-1 flex-col gap-6 sm:flex-none" data-testid="cloud-recovery-form">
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
            {#if recoveryRequestError}
              <Notice tone="danger">{recoveryRequestError}</Notice>
            {/if}
            {#if recoveryRequestNotice}
              <Notice tone="success">{recoveryRequestNotice}</Notice>
            {/if}
            <div class="flex justify-end">
              <Button variant="secondary" size="sm" type="submit" disabled={busy} loading={busyAction === 'recovery-request'} class="font-medium normal-case tracking-normal max-sm:min-h-11 max-sm:w-full">{$localizedText.cloud.recoveryView.requestSubmit}</Button>
            </div>
          </form>
          <Separator />
          <form class="flex flex-1 flex-col gap-4 sm:flex-none" on:submit|preventDefault={submitRecoveryConfirm}>
            <div class="space-y-4">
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
              {#if recoveryConfirmError}
                <Notice tone="danger">{recoveryConfirmError}</Notice>
              {/if}
              {#if recoveryConfirmNotice}
                <Notice tone="success">{recoveryConfirmNotice}</Notice>
              {/if}
            </div>
            <div class="mt-auto flex flex-col gap-3 pt-4 sm:mt-0 sm:pt-0">
              <nav class="flex justify-end text-xs sm:justify-start">
                <Link href="/login" tone="soft" underline="hover" class="inline-flex items-center max-sm:min-h-11 max-sm:text-sm" on:click={(e) => { e.preventDefault(); go('/login'); }}>{$localizedText.cloud.recoveryView.toLogin}</Link>
              </nav>
              <Separator />
              <Button variant="primary" size="md" type="submit" disabled={busy} loading={busyAction === 'recovery-confirm'} full class="monos-cta font-semibold normal-case tracking-normal max-sm:min-h-11">{$localizedText.cloud.recoveryView.confirmSubmit}</Button>
            </div>
          </form>
        </div>
      {/if}

      {#if !import.meta.env.PROD && view === 'bootstrap'}
        <form data-testid="cloud-bootstrap-form" class="flex flex-1 flex-col gap-6 sm:flex-none" on:submit|preventDefault={submitBootstrap}>
          <div class="space-y-4">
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
            {#if error}
              <Notice tone="danger">{error}</Notice>
            {/if}
          </div>
          <div class="mt-auto flex flex-col gap-3 pt-6 sm:mt-0 sm:pt-0">
            <nav class="flex justify-end text-xs sm:justify-start">
              <Link href="/login" tone="soft" underline="hover" class="inline-flex items-center max-sm:min-h-11 max-sm:text-sm" on:click={(e) => { e.preventDefault(); go('/login'); }}>{$localizedText.cloud.bootstrapView.toLogin}</Link>
            </nav>
            <Separator />
            <Button variant="primary" size="md" type="submit" disabled={busy} loading={busy} full class="monos-cta font-semibold normal-case tracking-normal max-sm:min-h-11">{$localizedText.cloud.bootstrapView.submit}</Button>
          </div>
        </form>
      {/if}

      {#if view === 'unverified'}
        <div data-testid="cloud-unverified" class="flex flex-1 flex-col gap-6 sm:flex-none">
          <div class="space-y-4">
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
              {#if error}
                <Notice tone="danger">{error}</Notice>
              {/if}
              {#if notice}
                <Notice tone="success">{notice}</Notice>
              {/if}
              <Button variant="primary" size="md" type="submit" disabled={busy} loading={busyAction === 'verify'} full class="monos-cta font-semibold normal-case tracking-normal max-sm:min-h-11">{$localizedText.cloud.verifyView.submit}</Button>
            </form>
          </div>
          <div class="mt-auto pt-4 sm:mt-0 sm:pt-0">
            <form class="flex justify-end" on:submit|preventDefault={submitUnverifiedRequest}>
              <Button variant="secondary" size="sm" type="submit" disabled={busy} loading={busyAction === 'unverified-resend'} class="font-medium normal-case tracking-normal max-sm:min-h-11 max-sm:w-full">{$localizedText.cloud.unverified.requestSubmit}</Button>
            </form>
          </div>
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
        </div>

        {#if serverOpen}
          <form in:collapse out:collapse class="flex flex-wrap items-end justify-end gap-2 text-left" on:submit|preventDefault={submitServerSwitch}>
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
            <Button variant="secondary" size="sm" type="submit" class="font-medium normal-case tracking-normal max-sm:min-h-11" disabled={serverBusy} loading={serverBusy}>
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
