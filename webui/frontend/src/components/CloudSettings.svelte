<script>
  import { pageVersion } from '../lib/app-update.js';
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { scrollBehavior } from '../lib/motion.js';
  import {
    Avatar,
    Badge,
    Button,
    Card,
    Checkbox,
    FieldControl,
    Notice,
    PasswordField,
    SelectField,
    Spinner,
    TextField,
  } from '@monos/ui';
  import { ShieldAlert } from 'lucide-svelte';
  import { createScrollSpy } from '../lib/scroll-spy.js';
  import CopyField from './CopyField.svelte';
  import SettingsDisclosure from './SettingsDisclosure.svelte';
  import SettingsThemePicker from './SettingsThemePicker.svelte';
  import ConfirmModal from './ConfirmModal.svelte';
  import SettingsNav from './SettingsNav.svelte';
  import { themes } from '../lib/themes.js';
  import {
    fontOptions,
    fontSizeOptions,
    editorFontSizeOptions,
    lineHeightOptions,
    contentWidthOptions,
  } from '../lib/fonts.js';
  import { applyWritingPreset as applyWritingPresetToStores, WRITING_PRESET } from '../lib/writing-preset.js';
  import { isSupportedLocale, locale, localeOptions, localizedText } from '../lib/strings.js';
  import { getViewCache, setViewCache } from '../lib/cloud/view-cache.js';
  import {
    activeTheme,
    themeMode,
    fontFamily,
    fontSize,
    editorFontSize,
    tabsToSpaces,
    lineHeight,
    contentWidth,
    settingsSection,
  } from '../stores.js';
  import { noteMode } from '../lib/note-mode.js';
  import { exportNotesArchive, importNotesArchive, previewNotesImport } from '../lib/backup.js';
  import { userCss } from '../lib/user-css.js';
  import { clearCloudCachedDataOnly, cloudOfflineState, getOfflineStats, removeCachedNote, syncVaultForOffline } from '../lib/cloud/offline.js';
  import {
    createE2eeKeyring,
    decryptE2eeNote,
    e2eeSession,
    encryptE2eeNote,
    getActiveE2eePassphrase,
    isClientE2eeNote,
    lockE2eeSession,
    recoverE2eeWithRecoveryKey,
    renewE2eeRecoveryKey,
    resolveE2eeSecret,
    startE2eeKeyring,
    rotateE2eePassphrase,
    setE2eeAutoEncrypt,
    unlockE2eeSession,
  } from '../lib/cloud/e2ee.js';
  import { generateQrSvg } from '../lib/qr-svg.js';
  import { deletePasskey, isWebAuthnSupported, listPasskeys, registerPasskey } from '../lib/cloud/webauthn.js';
  import {
    changePassword,
    cloudErrorText,
    cloudSession,
    disableTotp,
    disableUser,
    enableTotp,
    enableUser,
    getMfaStatus,
    invite,
    listAdminUsers,
    listSessions,
    logout,
    regenerateRecoveryCodes,
    revokeInvitation,
    revokeOtherSessions,
    revokeSession,
    setupTotp,
  } from '../lib/cloud/session.js';
  import { interfaceDateTime } from '../lib/date-format.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';

  function saveCloudPreference(patch) {
    try {
      const runtime = getVaultRuntime();
      void runtime.adapter.cloudPut('/api/cloud/preferences', patch).catch(() => {});
    } catch {
      // ignore when runtime is unavailable
    }
  }

  const dispatch = createEventDispatcher();

  let activeSection = 'cloud-settings-appearance';
  let scroller;
  let exportBusy = false;
  let folderExportBusy = false;
  let dataStatus = '';
  let dataError = '';
  let importInput;
  let pendingFile = null;
  let importPreview = null;
  let previewBusy = false;
  let importBusy = false;

  let inviteEmail = '';
  let inviteBusy = false;
  let inviteStatus = '';
  let inviteError = '';
  let logoutBusy = false;
  let logoutError = '';

  const cachedSettings = getViewCache('cloud-settings') || {};
  let mcp = cachedSettings.mcp || { enabled: false, hasToken: false, tokenPrefix: null, url: '', updatedAt: null };
  let mcpIssuedToken = '';
  let mcpStatus = cachedSettings.mcp ? 'ready' : 'loading';
  let mcpBusy = false;
  let mcpError = '';
  let mcpCheckboxNonce = 0;
  let emailCheckboxNonce = 0;
  let mcpCopied = '';
  let mcpCopyTimer;
  let confirmingMcpRenew = false;
  let mcpTokens = Array.isArray(cachedSettings.mcpTokens) ? cachedSettings.mcpTokens : [];
  let mcpNewTokenName = '';
  let mcpNewTokenScope = 'full';
  let mcpNewTokenSecret = '';
  let mcpTokenBusy = false;
  let mcpOAuthGrants = Array.isArray(cachedSettings.mcpOAuthGrants) ? cachedSettings.mcpOAuthGrants : [];
  let mcpOAuthError = '';
  let mcpOAuthBusy = false;
  let mcpAudit = Array.isArray(cachedSettings.mcpAudit) ? cachedSettings.mcpAudit : [];
  let mcpAuditLoading = false;
  let mcpTokensError = '';
  let mcpAuditError = '';
  let mcpSnippetOpen = false;
  let mcpOAuthOpen = false;
  let mcpTokensOpen = false;
  let mcpAuditOpen = false;
  let passwordOpen = false;
  let sessionsOpen = false;
  let usersOpen = false;

  let currentPassword = '';
  let newPassword = '';
  let confirmNewPassword = '';
  let revokeOthersOnPassword = true;
  let passwordBusy = false;
  let passwordStatus = '';
  let passwordError = '';

  let sessions = Array.isArray(cachedSettings.sessions) ? cachedSettings.sessions : [];
  let sessionsLoading = false;
  let sessionsError = '';
  let sessionsStatus = '';
  let sessionsBusy = false;

  let adminUsers = Array.isArray(cachedSettings.adminUsers) ? cachedSettings.adminUsers : [];
  let adminInvitations = Array.isArray(cachedSettings.adminInvitations) ? cachedSettings.adminInvitations : [];
  let adminLoading = false;
  let adminError = '';
  let adminBusy = false;

  function persistSettingsCache() {
    setViewCache('cloud-settings', {
      mcp,
      mcpTokens,
      mcpOAuthGrants,
      mcpAudit,
      sessions,
      adminUsers,
      adminInvitations,
    });
  }

  const desktopBridge = typeof window !== 'undefined' && window.monosDesktop?.mode === 'cloud'
    ? window.monosDesktop
    : null;
  let desktopCloudUrl = '';
  let desktopBusy = false;
  let desktopError = '';

  $: navItems = [
    { id: 'cloud-settings-appearance', label: $localizedText.cloud.settings.sections.appearance },
    { id: 'cloud-settings-data', label: $localizedText.cloud.settings.sections.data },
    { id: 'cloud-settings-mcp', label: $localizedText.cloud.settings.sections.mcp },
    { id: 'cloud-settings-account', label: $localizedText.cloud.settings.sections.account },
    ...(androidBridge ? [{ id: 'cloud-settings-app', label: $localizedText.cloud.settings.sections.app }] : []),
  ];

  $: mcpUrlResolved = mcp.url || (typeof window !== 'undefined' ? `${window.location.origin}/mcp` : '');
  $: mcpOAuthSnippet = `# Claude Code (OAuth 2.1)\nclaude mcp add --transport http monos ${mcpUrlResolved}\n\n# Codex CLI (OAuth 2.1)\ncodex mcp add monos --url ${mcpUrlResolved}`;
  $: mcpSnippet = JSON.stringify({
    mcpServers: {
      'monos-cloud': {
        url: mcpUrlResolved,
        headers: {
          Authorization: `Bearer ${mcpNewTokenSecret || mcpIssuedToken || '<YOUR_MCP_TOKEN>'}`,
        },
      },
    },
  }, null, 2);
  $: mcpScopeOptions = [
    { value: 'full', label: $localizedText.cloud.mcp.scopeFull },
    { value: 'write', label: $localizedText.cloud.mcp.scopeWrite },
    { value: 'read', label: $localizedText.cloud.mcp.scopeRead },
  ];

  $: themeModeChoices = [
    { value: 'system', label: $localizedText.settings.themeModeSystem },
    { value: 'light', label: $localizedText.settings.themeModeLight },
    { value: 'dark', label: $localizedText.settings.themeModeDark },
  ];
  $: localeSelectOptions = localeOptions.map((option) => ({ value: option.value, label: option.label }));
  $: fontSelectOptions = fontOptions.map((font) => ({
    value: font.name,
    label: font.category === 'system'
      ? $localizedText.settings.fontSystem
      : `${font.name} (${$localizedText.optionLabels.fontCategory?.[font.category] || font.category})`,
  }));
  $: fontSizeSelectOptions = fontSizeOptions.map((option) => ({
    value: option.value,
    label: `${$localizedText.optionLabels.fontSize[option.value] || option.name} (${option.base})`,
  }));
  $: editorFontSizeSelectOptions = editorFontSizeOptions.map((option) => ({
    value: option.value,
    label: `${$localizedText.optionLabels.fontSize[option.value] || option.name} (${option.base})`,
  }));
  $: lineHeightSelectOptions = lineHeightOptions.map((option) => ({
    value: option.value,
    label: $localizedText.optionLabels.lineHeight[option.value] || option.name,
  }));
  $: contentWidthSelectOptions = contentWidthOptions.map((option) => ({
    value: option.value,
    label: $localizedText.optionLabels.contentWidth[option.value] || option.name,
  }));
  $: tabsSelectOptions = [
    { value: 'off', label: $localizedText.settings.tabsOff },
    { value: '2', label: $localizedText.settings.tabs2 },
    { value: '4', label: $localizedText.settings.tabs4 },
  ];
  $: noteModeSelectOptions = [
    { value: 'rich', label: $localizedText.settings.noteModeRich },
    { value: 'split', label: $locale === 'ru' ? 'Разделить (Markdown + превью)' : 'Split (Markdown + Preview)' },
    { value: 'source', label: $localizedText.settings.noteModeSource },
  ];

  // --- Extended Cloud Integrations State ---
  let cssOpen = false;
  let typographyAdvancedOpen = false;
  let folderExportOpen = false;
  let offlineOcrOpen = false;
  let healthOpen = false;
  let healthLoaded = false;
  let healthLoading = false;
  let healthError = '';
  let healthReport = { broken: [], orphans: [], orphanCount: 0, stale: [], staleCount: 0, staleDays: 180 };
  let clipperOpen = false;
  let emailOpen = false;
  let pushOpen = false;
  let e2eeOpen = false;
  let folderList = [];
  let selectedExportFolder = '';
  let offlineBusy = false;
  let offlineStatus = '';
  let offlineError = '';
  let ocrStatus = null;
  let ocrBusy = false;
  let ocrError = '';

  let clipperToken = '';
  let clipperBusy = false;
  let clipperError = '';

  let emailCfg = { configured: false, enabled: false, folder: 'Inbox', tokenPrefix: null, webhookBase: '', webhookUrl: '' };
  let emailBusy = false;
  let emailStatus = '';
  let emailError = '';
  let confirmingEmailRotate = false;

  const pushSupported = typeof window !== 'undefined'
    && 'PushManager' in window
    && 'Notification' in window
    && 'serviceWorker' in navigator;
  let pushSubscribed = false;
  let pushBusy = false;
  let pushStatus = '';
  let pushError = '';

  let e2eePassphrase = '';
  let e2eePassphraseRepeat = '';
  let e2eeBusy = false;
  let e2eeBusyAction = '';
  let e2eeStatus = '';
  let e2eeError = '';
  let e2eeProgress = '';
  let e2eeKeyring = null;
  let e2eeRecoveryKeyShown = '';
  let e2eeRecoveryHint = '';
  let e2eeRecoveryInput = '';
  let e2eeNewPassphrase = '';
  let e2eeRenewOpen = false;
  let e2eeRenewPassphrase = '';
  let e2eeRotateOpen = false;
  let e2eeRecoverOpen = false;

  let mfaOpen = false;
  let mfaLoaded = false;
  let mfaStatus = { totpEnabled: false, enabledAt: null, recoveryCodesRemaining: 0, passkeysCount: 0 };
  let mfaSetup = null; // { setupToken, secret, otpauthUri, qrSvg }
  let mfaVerifyCode = '';
  let mfaPassword = '';
  let mfaRecoveryCodes = [];
  let mfaBusy = false;
  let mfaStatusMsg = '';
  let mfaError = '';

  let passkeysOpen = false;
  let passkeys = [];
  let passkeyName = '';
  let passkeyPassword = '';
  let passkeyCode = '';
  let passkeyBusy = false;
  let passkeyError = '';
  let passkeyStatus = '';
  $: passkeyProofReady = Boolean(passkeyPassword) && (!mfaStatus.totpEnabled || Boolean(passkeyCode.trim()));
  const passkeysSupported = isWebAuthnSupported();

  const androidBridge = typeof window !== 'undefined' ? window.MonosAndroid : null;
  const siteVersion = pageVersion();
  const androidVersion = androidBridge ? navigator.userAgent.match(/MonosAndroid\/([\w.-]+)/)?.[1] || '' : '';
  let androidBioAvailable = Boolean(androidBridge?.isBiometricAvailable?.());
  let androidBioEnabled = Boolean(androidBridge?.isBiometricLockEnabled?.());
  let androidUpdateStatus = '';
  let androidUpdateUrl = '';

  function handleAndroidUpdateResult(info) {
    if (!info || info.error) {
      androidUpdateStatus = $locale === 'ru' ? 'Не удалось проверить обновления' : 'Update check failed';
      androidUpdateUrl = '';
      return;
    }
    if (info.available && info.downloadUrl) {
      androidUpdateStatus = $locale === 'ru'
        ? `Доступна версия ${info.version}`
        : `Update ${info.version} is available`;
      androidUpdateUrl = String(info.downloadUrl);
    } else {
      androidUpdateStatus = $locale === 'ru'
        ? `У вас последняя версия (${info.currentVersion || ''})`
        : `You are up to date (${info.currentVersion || ''})`;
      androidUpdateUrl = '';
    }
  }

  $: if ((mfaOpen || passkeysOpen) && !mfaLoaded) {
    mfaLoaded = true;
    void loadMfaAndPasskeys();
  }

  async function loadMfaAndPasskeys() {
    try {
      const [status, list] = await Promise.all([
        getMfaStatus(),
        listPasskeys().catch(() => []),
      ]);
      if (status) mfaStatus = status;
      passkeys = Array.isArray(list) ? list : [];
    } catch {
      // ignore if endpoint unavailable in minimal mocks
    }
  }

  async function handleStartTotpSetup() {
    if (mfaBusy || !mfaPassword) return;
    mfaBusy = true;
    mfaError = '';
    mfaStatusMsg = '';
    try {
      const data = await setupTotp({ password: mfaPassword });
      mfaPassword = '';
      mfaSetup = { ...data, qrSvg: generateQrSvg(data.otpauthUri, { size: 176 }) };
      mfaVerifyCode = '';
    } catch (err) {
      mfaError = cloudErrorText(err, $localizedText) || err?.message || 'Setup failed';
    } finally {
      mfaBusy = false;
    }
  }

  async function handleEnableTotp() {
    if (!mfaSetup || !mfaVerifyCode.trim() || mfaBusy) return;
    mfaBusy = true;
    mfaError = '';
    try {
      const res = await enableTotp({ setupToken: mfaSetup.setupToken, code: mfaVerifyCode.trim() });
      mfaSetup = null;
      mfaVerifyCode = '';
      mfaRecoveryCodes = Array.isArray(res?.recoveryCodes) ? res.recoveryCodes : [];
      mfaStatus = { ...mfaStatus, totpEnabled: true, recoveryCodesRemaining: mfaRecoveryCodes.length };
      mfaStatusMsg = $locale === 'ru' ? 'Двухфакторная защита включена' : 'Two-factor authentication enabled';
    } catch (err) {
      mfaError = cloudErrorText(err, $localizedText) || err?.message || 'Enable failed';
    } finally {
      mfaBusy = false;
    }
  }

  async function handleDisableTotp() {
    if (!mfaPassword || !mfaVerifyCode.trim() || mfaBusy) return;
    mfaBusy = true;
    mfaError = '';
    try {
      await disableTotp({ password: mfaPassword, code: mfaVerifyCode.trim() });
      mfaStatus = { ...mfaStatus, totpEnabled: false, recoveryCodesRemaining: 0 };
      mfaRecoveryCodes = [];
      mfaPassword = '';
      mfaVerifyCode = '';
      mfaStatusMsg = $locale === 'ru' ? 'Двухфакторная защита отключена' : 'Two-factor authentication disabled';
    } catch (err) {
      mfaError = cloudErrorText(err, $localizedText) || err?.message || 'Disable failed';
    } finally {
      mfaBusy = false;
    }
  }

  async function handleRegenerateRecovery() {
    if (!mfaPassword || !mfaVerifyCode.trim() || mfaBusy) return;
    mfaBusy = true;
    mfaError = '';
    try {
      const res = await regenerateRecoveryCodes({ password: mfaPassword, code: mfaVerifyCode.trim() });
      mfaRecoveryCodes = Array.isArray(res?.recoveryCodes) ? res.recoveryCodes : [];
      mfaStatus = { ...mfaStatus, recoveryCodesRemaining: mfaRecoveryCodes.length };
      mfaPassword = '';
      mfaVerifyCode = '';
      mfaStatusMsg = $locale === 'ru' ? 'Выпущены новые резервные коды' : 'New recovery codes generated';
    } catch (err) {
      mfaError = cloudErrorText(err, $localizedText) || err?.message || 'Failed';
    } finally {
      mfaBusy = false;
    }
  }

  async function handleAddPasskey() {
    if (passkeyBusy || !passkeyProofReady) return;
    passkeyBusy = true;
    passkeyError = '';
    passkeyStatus = '';
    try {
      const created = await registerPasskey(passkeyName.trim() || 'Passkey', { password: passkeyPassword, code: passkeyCode.trim() });
      if (created) passkeys = [created, ...passkeys];
      passkeyName = '';
      passkeyPassword = '';
      passkeyStatus = $locale === 'ru' ? 'Passkey добавлен' : 'Passkey added';
    } catch (err) {
      passkeyError = cloudErrorText(err, $localizedText) || err?.message || ($locale === 'ru' ? 'Не удалось добавить Passkey' : 'Failed to register passkey');
    } finally {
      // A code works once, so the one in the field is of no use after any answer.
      passkeyCode = '';
      passkeyBusy = false;
    }
  }

  async function handleDeletePasskey(id) {
    if (passkeyBusy || !passkeyProofReady) return;
    passkeyBusy = true;
    passkeyError = '';
    try {
      await deletePasskey(id, { password: passkeyPassword, code: passkeyCode.trim() });
      passkeys = passkeys.filter((p) => p.id !== id);
      passkeyPassword = '';
    } catch (err) {
      passkeyError = cloudErrorText(err, $localizedText) || err?.message || 'Failed';
    } finally {
      passkeyCode = '';
      passkeyBusy = false;
    }
  }

  let e2eeKeyringFailed = false;

  async function loadE2eeKeyring() {
    e2eeKeyringFailed = false;
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudGet('/api/cloud/e2ee/keyring');
      e2eeKeyring = res?.keyring || null;
    } catch {
      e2eeKeyring = null;
      e2eeKeyringFailed = true;
    }
  }

  // A keyring that could not be read is not a missing one: writing over it would drop the real key.
  async function requireE2eeKeyring() {
    await loadE2eeKeyring();
    if (e2eeKeyringFailed) {
      throw new Error($locale === 'ru' ? 'Не удалось загрузить ключ, попробуйте ещё раз' : 'Could not load the key, try again');
    }
    return e2eeKeyring;
  }

  async function handleCreateE2eeRecovery() {
    const secret = getActiveE2eePassphrase();
    if (!secret || e2eeBusy) return;
    e2eeBusy = true;
    e2eeBusyAction = 'keyring';
    e2eeError = '';
    try {
      const existing = await requireE2eeKeyring();
      if (existing && !e2eeRenewOpen) {
        e2eeRotateOpen = false;
        e2eeRenewOpen = true;
        return;
      }
      const { recoveryKey, keyring } = existing
        ? await renewE2eeRecoveryKey(existing, e2eeRenewPassphrase)
        : await createE2eeKeyring(secret, e2eeRecoveryHint);
      await getVaultRuntime().adapter.cloudPut('/api/cloud/e2ee/keyring', keyring);
      e2eeKeyring = keyring;
      e2eeRecoveryKeyShown = recoveryKey;
      e2eeRenewOpen = false;
      e2eeRenewPassphrase = '';
      e2eeStatus = $locale === 'ru' ? 'Сохраните ключ восстановления в надёжном месте' : 'Save this recovery key in a safe place';
    } catch (err) {
      e2eeError = err?.code === 'wrong_passphrase'
        ? ($locale === 'ru' ? 'Неверный мастер-пароль E2EE' : 'Incorrect E2EE passphrase')
        : (err?.message || 'Failed');
    } finally {
      e2eeBusy = false;
      e2eeBusyAction = '';
    }
  }

  async function handleRotateE2eePassphrase() {
    const secret = getActiveE2eePassphrase();
    if (!secret || !e2eeNewPassphrase || e2eeBusy) return;
    e2eeBusy = true;
    e2eeBusyAction = 'rotate';
    e2eeError = '';
    try {
      const { recoveryKey, keyring } = await rotateE2eePassphrase(await requireE2eeKeyring(), secret, e2eeNewPassphrase);
      await getVaultRuntime().adapter.cloudPut('/api/cloud/e2ee/keyring', keyring);
      e2eeKeyring = keyring;
      if (recoveryKey) e2eeRecoveryKeyShown = recoveryKey;
      e2eeNewPassphrase = '';
      e2eeRotateOpen = false;
      e2eeStatus = $locale === 'ru' ? 'Мастер-фраза обновлена' : 'Passphrase updated';
    } catch (err) {
      e2eeError = err?.message || 'Rotate failed';
    } finally {
      e2eeBusy = false;
      e2eeBusyAction = '';
    }
  }

  async function handleRecoverE2eeKey() {
    if (!e2eeKeyring || !e2eeRecoveryInput.trim() || !e2eeNewPassphrase || e2eeBusy) return;
    e2eeBusy = true;
    e2eeBusyAction = 'recover';
    e2eeError = '';
    try {
      const recovered = await recoverE2eeWithRecoveryKey(e2eeKeyring, e2eeRecoveryInput.trim(), e2eeNewPassphrase);
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPut('/api/cloud/e2ee/keyring', recovered.keyring);
      e2eeKeyring = recovered.keyring;
      await unlockE2eeSession(recovered.secret, { autoEncrypt: false });
      e2eeRecoveryInput = '';
      e2eeNewPassphrase = '';
      e2eeRecoverOpen = false;
      e2eeStatus = $locale === 'ru' ? 'Доступ восстановлен и мастер-фраза обновлена' : 'Key recovered and passphrase updated';
    } catch (err) {
      e2eeError = err?.code === 'wrong_passphrase'
        ? ($locale === 'ru' ? 'Неверный ключ восстановления' : 'Invalid recovery key')
        : (err?.message || 'Recovery failed');
    } finally {
      e2eeBusy = false;
      e2eeBusyAction = '';
    }
  }

  function toggleAndroidBiometric(enabled) {
    try {
      androidBridge?.setBiometricLockEnabled?.(Boolean(enabled));
      androidBioEnabled = Boolean(enabled);
    } catch {
      androidBioEnabled = false;
    }
  }

  function triggerAndroidUpdateCheck() {
    try {
      androidUpdateStatus = $locale === 'ru' ? 'Проверяем обновления…' : 'Checking for updates…';
      androidBridge?.checkForUpdates?.();
    } catch {
      androidUpdateStatus = $locale === 'ru' ? 'Не удалось проверить обновления' : 'Update check failed';
    }
  }
  let confirmingE2eeAction = '';
  let confirmingRevokeOthers = false;
  let pendingDisableMember = null;

  async function loadExtendedCloudState() {
    try {
      const runtime = getVaultRuntime();
      const [dirs, ocr, em] = await Promise.allSettled([
        runtime.adapter.cloudGet('/api/cloud/directories'),
        runtime.adapter.cloudGet('/api/cloud/ocr/status'),
        runtime.adapter.cloudGet('/api/cloud/inbound-email'),
      ]);
      if (dirs.status === 'fulfilled' && Array.isArray(dirs.value)) {
        folderList = dirs.value.map((d) => String(d).replace(/^notes\/?/, '')).filter(Boolean);
        if (!selectedExportFolder && folderList.length) selectedExportFolder = folderList[0];
      }
      if (ocr.status === 'fulfilled' && ocr.value) ocrStatus = ocr.value;
      if (em.status === 'fulfilled' && em.value) emailCfg = { ...emailCfg, ...em.value };
      if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
        const reg = (await navigator.serviceWorker.getRegistration('/'))
          || (await navigator.serviceWorker.getRegistration('/cloud-sw.js'));
        const sub = await reg?.pushManager?.getSubscription?.();
        pushSubscribed = Boolean(sub);
      }
    } catch {
      // non-fatal settings load
    }
  }

  async function exportSelectedFolder() {
    if (!selectedExportFolder || folderExportBusy) return;
    folderExportBusy = true;
    dataError = '';
    dataStatus = '';
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudFetchRaw(`/api/cloud/backup/export?folder=${encodeURIComponent(selectedExportFolder)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const disposition = res.headers?.get?.('content-disposition') || '';
      const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
      const plainMatch = /filename="([^"]+)"/i.exec(disposition);
      let fileName = `monos-folder-${selectedExportFolder.replace(/[^a-zA-Z0-9_-]+/g, '-')}.zip`;
      if (utf8Match?.[1]) {
        try { fileName = decodeURIComponent(utf8Match[1]); } catch { /* fallback */ }
      } else if (plainMatch?.[1]) {
        fileName = plainMatch[1];
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      dataStatus = fileName;
    } catch (err) {
      dataError = err?.message || ($locale === 'ru' ? 'Не удалось экспортировать папку' : 'Folder export failed');
    } finally {
      folderExportBusy = false;
    }
  }

  let offlineStats = null;

  async function refreshOfflineStats() {
    if (!user?.id) return;
    try {
      offlineStats = await getOfflineStats(user.id);
    } catch {
      // ignore stats errors
    }
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!n) return '0 KB';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function runOfflineSync() {
    if (offlineBusy || !user?.id) return;
    offlineBusy = true;
    offlineError = '';
    offlineStatus = '';
    const phaseLabel = (phase) => {
      if ($locale !== 'ru') return phase === 'attachments' ? 'Attachments' : 'Notes';
      return phase === 'attachments' ? 'Вложения' : 'Заметки';
    };
    try {
      const runtime = getVaultRuntime();
      const stats = await syncVaultForOffline(user.id, runtime.adapter, (p) => {
        offlineStatus = `${phaseLabel(p.phase)}: ${p.done}/${p.total}`;
      });
      await refreshOfflineStats();
      offlineStatus = $locale === 'ru'
        ? `Сохранено: ${stats.notesCached} заметок, ${stats.attachmentsCached} вложений`
        : `Cached ${stats.notesCached} notes, ${stats.attachmentsCached} attachments`;
    } catch (err) {
      offlineError = err?.message || ($locale === 'ru' ? 'Не удалось сохранить офлайн-кэш' : 'Offline sync failed');
    } finally {
      offlineBusy = false;
    }
  }

  async function clearOfflineData() {
    offlineError = '';
    const res = await clearCloudCachedDataOnly();
    await refreshOfflineStats();
    offlineStatus = res?.pendingPreserved > 0
      ? ($locale === 'ru'
          ? `Офлайн-кэш очищен (неотправленные правки сохранены: ${res.pendingPreserved})`
          : `Offline cache cleared (${res.pendingPreserved} unsynced edits preserved)`)
      : ($locale === 'ru' ? 'Офлайн-кэш очищен' : 'Offline cache cleared');
  }

  async function runOcrReindex() {
    if (ocrBusy) return;
    ocrBusy = true;
    ocrError = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPost('/api/cloud/ocr/reindex', {});
      ocrStatus = await runtime.adapter.cloudGet('/api/cloud/ocr/status');
    } catch (err) {
      ocrError = err?.body?.detail || err?.message || ($locale === 'ru' ? 'Не удалось переиндексировать OCR' : 'OCR reindex failed');
    } finally {
      ocrBusy = false;
    }
  }

  async function loadVaultHealth() {
    if (healthLoading) return;
    healthLoading = true;
    healthError = '';
    try {
      const runtime = getVaultRuntime();
      const data = await runtime.adapter.cloudGet('/api/cloud/notes/maintenance');
      healthReport = {
        broken: Array.isArray(data?.broken) ? data.broken : [],
        orphans: Array.isArray(data?.orphans) ? data.orphans : [],
        orphanCount: Number(data?.orphanCount || 0),
        stale: Array.isArray(data?.stale) ? data.stale : [],
        staleCount: Number(data?.staleCount || 0),
        staleDays: Number(data?.staleDays || 180),
      };
      healthLoaded = true;
    } catch {
      healthError = $localizedText.cloud.settings.healthError;
    } finally {
      healthLoading = false;
    }
  }

  $: if (healthOpen && !healthLoaded && !healthLoading) {
    void loadVaultHealth();
  }

  function openHealthNote(item) {
    if (!item?.path) return;
    dispatch('navigate', {
      id: item.id,
      path: item.path,
      name: item.name || String(item.path).split('/').pop().replace(/\.md$/i, ''),
      isDir: false,
    });
  }

  async function createClipperToken() {
    if (clipperBusy) return;
    clipperBusy = true;
    clipperError = '';
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudPost('/api/cloud/mcp/tokens', { name: 'Web Clipper' });
      clipperToken = res?.token || '';
      void loadMcpTokensAndAudit();
    } catch (err) {
      clipperError = err?.body?.detail || err?.message || ($locale === 'ru' ? 'Не удалось создать токен' : 'Failed to create token');
    } finally {
      clipperBusy = false;
    }
  }

  async function saveEmailConfig(nextEnabled = emailCfg.enabled) {
    if (emailBusy) return;
    emailBusy = true;
    emailError = '';
    emailStatus = '';
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudPut('/api/cloud/inbound-email', {
        enabled: Boolean(nextEnabled),
        folder: emailCfg.folder || 'Inbox',
      });
      emailCfg = { ...emailCfg, ...res, webhookUrl: res.webhookUrl || emailCfg.webhookUrl };
      emailStatus = $locale === 'ru' ? 'Сохранено' : 'Saved';
    } catch (err) {
      emailError = err?.body?.detail || err?.message || ($locale === 'ru' ? 'Ошибка сохранения' : 'Failed');
      emailCheckboxNonce += 1;
    } finally {
      emailBusy = false;
    }
  }

  async function rotateEmailToken() {
    confirmingEmailRotate = false;
    if (emailBusy) return;
    emailBusy = true;
    emailError = '';
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudPost('/api/cloud/inbound-email/rotate', {});
      emailCfg = { ...emailCfg, ...res };
      emailStatus = $locale === 'ru' ? 'Токен обновлён' : 'Webhook token rotated';
    } catch (err) {
      emailError = err?.body?.detail || err?.message || ($locale === 'ru' ? 'Не удалось обновить токен' : 'Failed to rotate webhook');
      emailCheckboxNonce += 1;
    } finally {
      emailBusy = false;
    }
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    const output = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) output[i] = rawData.charCodeAt(i);
    return output;
  }

  async function togglePushSubscription() {
    if (pushBusy) return;
    pushBusy = true;
    pushError = '';
    pushStatus = '';
    try {
      const runtime = getVaultRuntime();
      const reg = (await navigator.serviceWorker?.getRegistration?.('/'))
        || (await navigator.serviceWorker?.getRegistration?.('/cloud-sw.js'));
      if (!reg) throw new Error($locale === 'ru' ? 'Service worker не активен' : 'Service worker not registered');
      if (pushSubscribed) {
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await runtime.adapter.cloudDel('/api/cloud/push/subscribe', { body: JSON.stringify({ endpoint: sub.endpoint }), headers: { 'Content-Type': 'application/json' } });
          await sub.unsubscribe();
        }
        pushSubscribed = false;
        pushStatus = $locale === 'ru' ? 'Отключено' : 'Disabled';
      } else {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') throw new Error($locale === 'ru' ? 'Доступ к уведомлениям отклонён' : 'Notification permission denied');
        const { publicKey } = await runtime.adapter.cloudGet('/api/cloud/push/vapid-public-key');
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
        await runtime.adapter.cloudPost('/api/cloud/push/subscribe', sub.toJSON());
        pushSubscribed = true;
        pushStatus = $locale === 'ru' ? 'Включено' : 'Enabled';
      }
    } catch (err) {
      pushError = err?.message || ($locale === 'ru' ? 'Не удалось настроить уведомления' : 'Push setup failed');
    } finally {
      pushBusy = false;
    }
  }

  async function sendPushTest() {
    if (pushBusy) return;
    pushBusy = true;
    pushError = '';
    pushStatus = '';
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudPost('/api/cloud/push/test', {});
      const sent = Number(res?.sent ?? 0);
      const failed = Number(res?.failed ?? 0);
      if (failed > 0 && sent === 0) {
        pushError = $locale === 'ru' ? `Не удалось отправить уведомления: ${failed}` : `Failed to deliver notifications: ${failed}`;
      } else {
        pushStatus = failed > 0
          ? ($locale === 'ru' ? `Отправлено: ${sent}, ошибок: ${failed}` : `Sent: ${sent}, failed: ${failed}`)
          : ($locale === 'ru' ? `Отправлено: ${sent}` : `Sent: ${sent}`);
      }
    } catch (err) {
      pushError = err?.body?.detail || err?.message || ($locale === 'ru' ? 'Не удалось отправить тест' : 'Failed to send test');
    } finally {
      pushBusy = false;
    }
  }

  async function handleUnlockE2ee() {
    if (!e2eePassphrase || e2eeBusy) return;
    if (!e2eeKeyring && e2eePassphraseRepeat !== e2eePassphrase) {
      e2eeError = $localizedText.lock.passphraseMismatch;
      return;
    }
    e2eeBusy = true;
    e2eeBusyAction = 'unlock';
    e2eeError = '';
    e2eeStatus = '';
    try {
      const runtime = getVaultRuntime();
      let activeSecret = await resolveE2eeSecret({ adapter: runtime.adapter, passphrase: e2eePassphrase })
        .catch((err) => {
          if (err?.code === 'wrong_passphrase') throw new Error($locale === 'ru' ? 'Неверный мастер-пароль E2EE' : 'Incorrect E2EE passphrase');
          throw new Error($locale === 'ru' ? 'Не удалось загрузить ключ, попробуйте ещё раз' : 'Could not load the key, try again');
        });
      const firstUse = !(await requireE2eeKeyring()) && !(await collectAllNotesForE2ee(runtime)).some((note) => note.e2ee);
      if (firstUse) {
        const started = await startE2eeKeyring(e2eePassphrase);
        await runtime.adapter.cloudPut('/api/cloud/e2ee/keyring', started.keyring);
        activeSecret = started.secret;
        e2eeKeyring = started.keyring;
        e2eeRecoveryKeyShown = started.recoveryKey;
      }
      await unlockE2eeSession(activeSecret, { autoEncrypt: false });
      e2eePassphrase = '';
      e2eePassphraseRepeat = '';
      if (firstUse) e2eeStatus = $locale === 'ru' ? 'Сохраните ключ восстановления в надёжном месте' : 'Save this recovery key in a safe place';
      else e2eeStatus = $locale === 'ru' ? 'Ключ разблокирован в памяти браузера' : 'Master key unlocked in memory';
    } catch (err) {
      e2eeError = err?.message || ($locale === 'ru' ? 'Не удалось разблокировать ключ' : 'Unlock failed');
    } finally {
      e2eeBusy = false;
      e2eeBusyAction = '';
    }
  }

  async function collectAllNotesForE2ee(runtime) {
    const collected = [];
    const seen = new Set();
    let offset = 0;
    for (;;) {
      const list = await runtime.adapter.listNotes({ limit: 100, offset });
      const batch = list.notes || [];
      if (batch.length === 0) break;
      for (const n of batch) {
        if (!seen.has(n.id)) {
          seen.add(n.id);
          collected.push(n);
        }
      }
      offset += batch.length;
      if (list.total && offset >= list.total) break;
      if (batch.length < 100) break;
    }
    return collected;
  }

  async function batchEncryptAllE2ee() {
    confirmingE2eeAction = '';
    const pass = getActiveE2eePassphrase();
    if (!pass || e2eeBusy) return;
    e2eeBusy = true;
    e2eeBusyAction = 'encrypt';
    e2eeError = '';
    e2eeProgress = '';
    let count = 0;
    try {
      const runtime = getVaultRuntime();
      const targets = await collectAllNotesForE2ee(runtime);
      for (let i = 0; i < targets.length; i += 1) {
        const n = targets[i];
        e2eeProgress = `${i + 1}/${targets.length}`;
        if (n.locked) continue;
        const snap = await runtime.adapter.readNote(n);
        if (snap.info?.locked || isClientE2eeNote(snap.content)) continue;
        const sealed = await encryptE2eeNote(snap.content, pass);
        await runtime.adapter.cloudPut(`/api/cloud/notes/${encodeURIComponent(n.id)}`, {
          content: sealed,
          baseVersion: snap.ref.version,
        });
        if (user?.id) await removeCachedNote(user.id, n.id);
        count += 1;
      }
      e2eeStatus = $locale === 'ru' ? `Зашифровано заметок: ${count}` : `Encrypted ${count} notes`;
    } catch (err) {
      e2eeError = err?.message || ($locale === 'ru' ? 'Не удалось зашифровать заметки' : 'Batch encrypt failed');
    } finally {
      e2eeProgress = '';
      e2eeBusy = false;
      e2eeBusyAction = '';
    }
  }

  async function batchDecryptAllE2ee() {
    confirmingE2eeAction = '';
    const pass = getActiveE2eePassphrase();
    if (!pass || e2eeBusy) return;
    e2eeBusy = true;
    e2eeBusyAction = 'decrypt';
    e2eeError = '';
    e2eeProgress = '';
    let count = 0;
    try {
      const runtime = getVaultRuntime();
      const targets = await collectAllNotesForE2ee(runtime);
      for (let i = 0; i < targets.length; i += 1) {
        const n = targets[i];
        e2eeProgress = `${i + 1}/${targets.length}`;
        const res = await runtime.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(n.id)}`);
        const note = res?.note;
        if (!note?.e2ee || !note?.ciphertext) continue;
        const plain = await decryptE2eeNote(note.ciphertext, pass);
        await runtime.adapter.cloudPut(`/api/cloud/notes/${encodeURIComponent(n.id)}/e2ee-content`, {
          content: plain,
          baseVersion: note.version,
        });
        runtime.adapter.untrackE2eeNote?.(n.id);
        count += 1;
      }
      e2eeStatus = $locale === 'ru' ? `Расшифровано заметок: ${count}` : `Decrypted ${count} notes`;
    } catch (err) {
      e2eeError = err?.message || ($locale === 'ru' ? 'Не удалось расшифровать заметки (проверьте пароль)' : 'Batch decrypt failed (check passphrase)');
    } finally {
      e2eeProgress = '';
      e2eeBusy = false;
      e2eeBusyAction = '';
    }
  }

  $: user = $cloudSession.user;
  $: isOwner = user?.role === 'owner';
  $: roleLabel = isOwner ? $localizedText.cloud.settings.roleOwner : $localizedText.cloud.settings.roleMember;

  const scrollSpy = createScrollSpy({
    getScroller: () => scroller,
    getItems: () => navItems,
    onActive: (id) => { activeSection = id; },
  });

  function scheduleUpdateActive() {
    scrollSpy.schedule();
  }

  function goToSection(event) {
    const id = event.detail;
    const node = document.getElementById(id);
    if (!node) return;
    activeSection = id;
    scrollSpy.lock();
    node.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  }

  function selectTheme(next) {
    if (next && themes[next]) {
      activeTheme.set(next);
      saveCloudPreference({ theme: next });
    }
  }

  function onThemeModeChange(event) {
    const next = typeof event?.detail === 'string' ? event.detail : event?.detail?.value;
    if (next) {
      themeMode.set(next);
      saveCloudPreference({ themeMode: next });
    }
  }

  function applyWritingPreset() {
    applyWritingPresetToStores({ fontFamily, editorFontSize, contentWidth, lineHeight });
    saveCloudPreference({ ...WRITING_PRESET });
  }

  function bindPrefSelect(store, key) {
    return (event) => {
      const next = event?.currentTarget?.value ?? event?.target?.value;
      if (next !== undefined && next !== '') {
        store.set(next);
        saveCloudPreference({ [key]: next });
      }
    };
  }

  async function handleExport() {
    exportBusy = true;
    dataStatus = '';
    dataError = '';
    try {
      const name = await exportNotesArchive({
        onError: (message) => { dataError = message || $localizedText.cloud.settings.exportFailed; },
      });
      if (name) dataStatus = name;
    } finally {
      exportBusy = false;
    }
  }

  async function handleFileSelected(event) {
    const file = event?.currentTarget?.files?.[0];
    if (importInput) importInput.value = '';
    if (!file) return;
    pendingFile = file;
    importPreview = null;
    dataStatus = '';
    dataError = '';
    previewBusy = true;
    try {
      const result = await previewNotesImport(file);
      if (!result.ok) {
        dataError = result.detail || $localizedText.cloud.settings.importFailed;
        pendingFile = null;
        return;
      }
      importPreview = result.data;
    } catch (error) {
      dataError = error?.message || $localizedText.cloud.settings.importFailed;
      pendingFile = null;
    } finally {
      previewBusy = false;
    }
  }

  function cancelImport() {
    pendingFile = null;
    importPreview = null;
  }

  async function confirmImport() {
    if (!pendingFile || importBusy) return;
    importBusy = true;
    dataError = '';
    dataStatus = '';
    try {
      const result = await importNotesArchive(pendingFile);
      if (!result.ok) {
        dataError = result.detail || $localizedText.cloud.settings.importFailed;
        return;
      }
      const importedCount = Number(result.data?.imported ?? 0);
      const relinked = Number(result.data?.relinkedCount ?? 0);
      const formatTag = result.data?.format ? ` (${result.data.format})` : '';
      const relinkTag = relinked > 0 ? `, ${$locale === 'ru' ? `ссылок исправлено: ${relinked}` : `relinked: ${relinked}`}` : '';
      dataStatus = `${$localizedText.cloud.settings.importDone(importedCount)}${formatTag}${relinkTag}`;
      pendingFile = null;
      importPreview = null;
      dispatch('notesImported', result.data);
    } catch (error) {
      dataError = error?.message || $localizedText.cloud.settings.importFailed;
    } finally {
      importBusy = false;
    }
  }

  function formatMoment(ts) {
    if (!ts) return '';
    try { return interfaceDateTime(new Date(ts), $locale); } catch { return ''; }
  }

  function describeUserAgent(ua) {
    const raw = String(ua || '').trim();
    if (!raw) return $locale === 'ru' ? 'Браузер' : 'Browser';
    const os = /iPhone|iPad/i.test(raw) ? 'iOS'
      : /Android/i.test(raw) ? 'Android'
      : /Mac OS X|Macintosh/i.test(raw) ? 'macOS'
      : /Windows/i.test(raw) ? 'Windows'
      : /Linux/i.test(raw) ? 'Linux'
      : '';
    const browser = /Electron\//i.test(raw) ? 'Monos Desktop'
      : /Edg\//i.test(raw) ? 'Edge'
      : /Chrome\//i.test(raw) ? 'Chrome'
      : /Firefox\//i.test(raw) ? 'Firefox'
      : /Safari\//i.test(raw) ? 'Safari'
      : raw.slice(0, 32);
    return os ? `${browser} (${os})` : browser;
  }

  async function handleInvite() {
    const email = inviteEmail.trim();
    if (!email || inviteBusy) return;
    inviteBusy = true;
    inviteStatus = '';
    inviteError = '';
    try {
      await invite({ email });
      inviteEmail = '';
      inviteStatus = $localizedText.cloud.inviteSent;
      void loadAdmin();
    } catch (err) {
      inviteError = cloudErrorText(err, $localizedText) || $localizedText.cloud.settings.inviteError;
    } finally {
      inviteBusy = false;
    }
  }

  async function handleChangePassword() {
    if (passwordBusy) return;
    passwordStatus = '';
    passwordError = '';
    if (newPassword !== confirmNewPassword) {
      passwordError = $localizedText.cloud.settings.passwordMismatch;
      return;
    }
    passwordBusy = true;
    try {
      await changePassword({ currentPassword, newPassword, revokeOtherSessions: revokeOthersOnPassword });
      currentPassword = '';
      newPassword = '';
      confirmNewPassword = '';
      passwordStatus = $localizedText.cloud.settings.passwordSaved;
      void loadSessions();
    } catch (err) {
      passwordError = cloudErrorText(err, $localizedText) || $localizedText.cloud.settings.passwordError;
    } finally {
      passwordBusy = false;
    }
  }

  async function loadSessions() {
    if (sessions.length === 0) sessionsLoading = true;
    sessionsError = '';
    try {
      const data = await listSessions();
      sessions = Array.isArray(data?.sessions) ? data.sessions : [];
      persistSettingsCache();
    } catch {
      sessionsError = $localizedText.cloud.settings.sessionsError;
    } finally {
      sessionsLoading = false;
    }
  }

  async function handleRevokeSession(sessionId) {
    if (sessionsBusy) return;
    sessionsBusy = true;
    sessionsError = '';
    sessionsStatus = '';
    try {
      const res = await revokeSession(sessionId);
      if (res?.current) {
        window.location.reload();
        return;
      }
      await loadSessions();
    } catch (err) {
      sessionsError = cloudErrorText(err, $localizedText) || $localizedText.cloud.settings.sessionsError;
    } finally {
      sessionsBusy = false;
    }
  }

  async function handleRevokeOthers() {
    if (sessionsBusy) return;
    sessionsBusy = true;
    sessionsError = '';
    sessionsStatus = '';
    try {
      const res = await revokeOtherSessions();
      sessionsStatus = $localizedText.cloud.settings.sessionRevokedOthers(Number(res?.revoked ?? 0));
      await loadSessions();
    } catch (err) {
      sessionsError = cloudErrorText(err, $localizedText) || $localizedText.cloud.settings.sessionsError;
    } finally {
      sessionsBusy = false;
    }
  }

  async function loadAdmin() {
    if (!isOwner) return;
    if (adminUsers.length === 0 && adminInvitations.length === 0) adminLoading = true;
    adminError = '';
    try {
      const data = await listAdminUsers();
      adminUsers = Array.isArray(data?.users) ? data.users : [];
      adminInvitations = Array.isArray(data?.invitations) ? data.invitations : [];
      persistSettingsCache();
    } catch {
      adminError = $localizedText.cloud.settings.adminError;
    } finally {
      adminLoading = false;
    }
  }

  async function handleRevokeInvite(id) {
    if (adminBusy) return;
    adminBusy = true;
    adminError = '';
    try {
      await revokeInvitation(id);
      await loadAdmin();
    } catch (err) {
      adminError = cloudErrorText(err, $localizedText) || $localizedText.cloud.settings.adminError;
    } finally {
      adminBusy = false;
    }
  }

  async function handleToggleUserDisabled(member) {
    if (adminBusy) return;
    adminBusy = true;
    adminError = '';
    try {
      if (member.disabledAt) await enableUser(member.id);
      else await disableUser(member.id);
      await loadAdmin();
    } catch (err) {
      adminError = cloudErrorText(err, $localizedText) || $localizedText.cloud.settings.adminError;
    } finally {
      adminBusy = false;
    }
  }

  function scopesForPreset(preset) {
    if (preset === 'read') return ['mcp:read'];
    if (preset === 'write') return ['mcp:read', 'mcp:write'];
    return ['mcp:read', 'mcp:write', 'mcp:admin'];
  }

  function formatScopeLabel(scopeStr) {
    const s = String(scopeStr || '');
    if (s.includes('mcp:admin')) return $localizedText.cloud.mcp.scopeFull;
    if (s.includes('mcp:write')) return $localizedText.cloud.mcp.scopeWrite;
    return $localizedText.cloud.mcp.scopeRead;
  }

  async function loadMcpTokensAndAudit() {
    mcpAuditLoading = true;
    mcpTokensError = '';
    mcpAuditError = '';
    mcpOAuthError = '';
    try {
      const runtime = getVaultRuntime();
      const [tokRes, audRes, oauthRes] = await Promise.allSettled([
        runtime.adapter.cloudGet('/api/cloud/mcp/tokens'),
        runtime.adapter.cloudGet('/api/cloud/mcp/audit'),
        runtime.adapter.cloudGet('/api/cloud/mcp/oauth/grants'),
      ]);
      if (tokRes.status === 'fulfilled' && tokRes.value?.tokens) mcpTokens = tokRes.value.tokens;
      else if (tokRes.status === 'rejected') mcpTokensError = cloudErrorText(tokRes.reason, $localizedText) || $localizedText.cloud.mcp.loadFailed;
      if (audRes.status === 'fulfilled' && audRes.value?.items) mcpAudit = audRes.value.items;
      else if (audRes.status === 'rejected') mcpAuditError = cloudErrorText(audRes.reason, $localizedText) || $localizedText.cloud.mcp.loadFailed;
      if (oauthRes.status === 'fulfilled' && Array.isArray(oauthRes.value?.grants)) mcpOAuthGrants = oauthRes.value.grants;
      else if (oauthRes.status === 'rejected') mcpOAuthError = cloudErrorText(oauthRes.reason, $localizedText) || $localizedText.cloud.mcp.oauthLoadFailed;
      persistSettingsCache();
    } finally {
      mcpAuditLoading = false;
    }
  }

  async function handleRevokeOAuthGrant(grantId) {
    if (mcpOAuthBusy) return;
    mcpOAuthBusy = true;
    mcpOAuthError = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/mcp/oauth/grants/${encodeURIComponent(grantId)}`);
      await loadMcpTokensAndAudit();
    } catch (err) {
      mcpOAuthError = cloudErrorText(err, $localizedText) || $localizedText.cloud.mcp.saveFailed;
    } finally {
      mcpOAuthBusy = false;
    }
  }

  async function handleCreateNamedToken() {
    const name = mcpNewTokenName.trim();
    if (!name || mcpTokenBusy) return;
    mcpTokenBusy = true;
    mcpError = '';
    mcpNewTokenSecret = '';
    try {
      const runtime = getVaultRuntime();
      const data = await runtime.adapter.cloudPost('/api/cloud/mcp/tokens', {
        name,
        scopes: scopesForPreset(mcpNewTokenScope),
      });
      mcpNewTokenName = '';
      mcpNewTokenSecret = data?.token || '';
      await loadMcpTokensAndAudit();
    } catch (err) {
      mcpError = cloudErrorText(err, $localizedText) || $localizedText.cloud.mcp.saveFailed;
    } finally {
      mcpTokenBusy = false;
    }
  }

  async function handleRevokeNamedToken(tokenId) {
    if (mcpTokenBusy) return;
    mcpTokenBusy = true;
    mcpError = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/mcp/tokens/${encodeURIComponent(tokenId)}`);
      await loadMcpTokensAndAudit();
    } catch (err) {
      mcpError = cloudErrorText(err, $localizedText) || $localizedText.cloud.mcp.saveFailed;
    } finally {
      mcpTokenBusy = false;
    }
  }

  async function handleLogout() {
    if (logoutBusy) return;
    logoutBusy = true;
    logoutError = '';
    try {
      await logout();
    } catch (err) {
      logoutError = cloudErrorText(err, $localizedText) || $localizedText.cloud.settings.logoutError;
    } finally {
      logoutBusy = false;
    }
  }

  async function loadMcp() {
    if (mcpStatus !== 'ready') mcpStatus = 'loading';
    mcpError = '';
    try {
      const runtime = getVaultRuntime();
      const data = await runtime.adapter.cloudGet('/api/cloud/mcp');
      mcp = {
        enabled: Boolean(data?.enabled),
        hasToken: Boolean(data?.hasToken),
        tokenPrefix: data?.tokenPrefix ?? null,
        url: data?.url ?? '',
        updatedAt: data?.updatedAt ?? null,
      };
      mcpStatus = 'ready';
      persistSettingsCache();
    } catch {
      if (mcpStatus !== 'ready') mcpStatus = 'error';
    }
  }

  async function toggleMcp(nextEnabled) {
    if (mcpBusy) return;
    mcpBusy = true;
    mcpError = '';
    try {
      const runtime = getVaultRuntime();
      const data = await runtime.adapter.cloudPut('/api/cloud/mcp', { enabled: Boolean(nextEnabled) });
      mcp = {
        enabled: Boolean(data?.enabled),
        hasToken: Boolean(data?.hasToken),
        tokenPrefix: data?.tokenPrefix ?? null,
        url: data?.url ?? mcp.url,
        updatedAt: data?.updatedAt ?? mcp.updatedAt,
      };
      if (data?.token) mcpIssuedToken = data.token;
      persistSettingsCache();
    } catch (err) {
      mcpError = cloudErrorText(err, $localizedText) || $localizedText.cloud.mcp.saveFailed;
      mcpCheckboxNonce += 1;
      await tick();
      document.getElementById('cloud-mcp-enabled')?.focus();
    } finally {
      mcpBusy = false;
    }
  }

  async function renewMcpToken() {
    confirmingMcpRenew = false;
    if (mcpBusy) return;
    mcpBusy = true;
    mcpError = '';
    try {
      const runtime = getVaultRuntime();
      const data = await runtime.adapter.cloudPost('/api/cloud/mcp/token', {});
      mcp = {
        enabled: Boolean(data?.enabled),
        hasToken: Boolean(data?.hasToken),
        tokenPrefix: data?.tokenPrefix ?? null,
        url: data?.url ?? mcp.url,
        updatedAt: data?.updatedAt ?? mcp.updatedAt,
      };
      mcpIssuedToken = data?.token || '';
      persistSettingsCache();
    } catch (err) {
      mcpError = cloudErrorText(err, $localizedText) || $localizedText.cloud.mcp.saveFailed;
    } finally {
      mcpBusy = false;
    }
  }

  async function copyMcp(text, key) {
    mcpError = '';
    try {
      await navigator.clipboard.writeText(String(text || ''));
      mcpCopied = key;
      clearTimeout(mcpCopyTimer);
      mcpCopyTimer = setTimeout(() => { mcpCopied = ''; }, 1800);
    } catch {
      mcpError = $localizedText.cloud.mcp.copyFailed;
    }
  }

  async function connectDesktopCloud() {
    if (!desktopBridge || desktopBusy) return;
    desktopBusy = true;
    desktopError = '';
    try {
      const res = await desktopBridge.switchToCloud(desktopCloudUrl);
      if (res && res.ok === false) {
        desktopError = $localizedText.cloud.desktop.invalidUrl;
      }
    } catch {
      desktopError = $localizedText.cloud.desktop.invalidUrl;
    } finally {
      desktopBusy = false;
    }
  }

  onMount(async () => {
    void loadMcp();
    void loadMcpTokensAndAudit();
    void loadSessions();
    void loadExtendedCloudState();
    void refreshOfflineStats();
    if (isOwner) void loadAdmin();
    if (desktopBridge) {
      try {
        const cfg = await desktopBridge.getConfig();
        desktopCloudUrl = cfg?.cloudUrl || cfg?.defaultCloudUrl || window.location.origin;
      } catch {
        desktopCloudUrl = window.location.origin;
      }
    }
    if (androidBridge) {
      window.__monosOnUpdateCheckResult = handleAndroidUpdateResult;
    }
    const requestedSection = $settingsSection;
    if (requestedSection) {
      settingsSection.set('');
      await tick();
      goToSection({ detail: requestedSection });
    }
  });

  onDestroy(() => {
    scrollSpy.destroy();
    clearTimeout(mcpCopyTimer);
    if (typeof window !== 'undefined' && window.__monosOnUpdateCheckResult === handleAndroidUpdateResult) {
      delete window.__monosOnUpdateCheckResult;
    }
  });
</script>

<div class="safe-bottom-scroll monos-calm h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8" bind:this={scroller} on:scroll={scheduleUpdateActive} data-testid="cloud-settings">
  <div class="mx-auto w-full max-w-6xl">
    <div class="mb-6">
      <h1 class="truncate font-serif text-3xl tracking-tight text-ink">{$localizedText.cloud.settings.title}</h1>
      <p class="mt-2 max-w-xl text-sm leading-relaxed text-ink-soft">{$localizedText.cloud.settings.hint}</p>
    </div>

    <div class="lg:grid lg:grid-cols-[9.5rem_minmax(0,1fr)] lg:gap-8">
      <SettingsNav items={navItems} active={activeSection} on:go={goToSection} />

      <div class="min-w-0 space-y-8">
        <section
          id="cloud-settings-appearance"
          class="space-y-6 scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] lg:scroll-mt-6"
          data-testid="cloud-settings-appearance"
          aria-label={$localizedText.cloud.settings.sections.appearance}
        >
          <SettingsThemePicker
            cloudStyle={true}
            localeId="cloud-pref-locale"
            localeTestid="cloud-pref-locale"
            localeValue={$locale}
            localeOptions={localeSelectOptions}
            localeLabel={$localizedText.settings.interfaceLanguage}
            modeValue={$themeMode}
            modeOptions={themeModeChoices}
            modeLabel={$localizedText.settings.themeMode}
            {themes}
            themeNames={$localizedText.settings.themeNames || {}}
            activeThemeKey={$activeTheme}
            colorThemeLabel={$localizedText.settings.colorTheme}
            gridClass="grid-cols-2 sm:grid-cols-3 xl:grid-cols-6"
            themeTestidPrefix="cloud-pref-theme-"
            on:localeChange={(e) => {
              if (isSupportedLocale(e.detail)) {
                locale.set(e.detail);
                saveCloudPreference({ locale: e.detail });
              }
            }}
            on:modeChange={onThemeModeChange}
            on:themeSelect={(e) => selectTheme(e.detail)}
          />

          <Card padding="lg" class="space-y-4 !border-[var(--monos-card-border)] !bg-[var(--monos-card-bg)] [box-shadow:var(--monos-card-shadow)]">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="space-y-1">
                <h2 class="text-sm font-semibold text-ink">{$localizedText.cloud.settings.typographyTitle}</h2>
                <p class="max-w-lg text-xs leading-relaxed text-ink-faint">{$localizedText.settings.presetWritingHint}</p>
              </div>
              <Button variant="secondary" size="sm" class="ml-auto shrink-0 normal-case tracking-normal font-medium" on:click={applyWritingPreset}>{$localizedText.settings.presetWriting}</Button>
            </div>

            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6">
              <SelectField
                id="cloud-pref-font"
                variant="boxed"
                label={$localizedText.settings.font}
                options={fontSelectOptions}
                value={$fontFamily}
                on:change={bindPrefSelect(fontFamily, 'fontFamily')}
              />
              <SelectField
                id="cloud-pref-size"
                variant="boxed"
                label={$localizedText.settings.size}
                hint={$localizedText.settings.sizeHint}
                options={fontSizeSelectOptions}
                value={$fontSize}
                on:change={bindPrefSelect(fontSize, 'fontSize')}
              />
              <SelectField
                id="cloud-pref-editor-size"
                variant="boxed"
                label={$localizedText.settings.fontSize}
                hint={$localizedText.settings.fontSizeHint}
                options={editorFontSizeSelectOptions}
                value={$editorFontSize}
                on:change={bindPrefSelect(editorFontSize, 'editorFontSize')}
              />
            </div>

            <SettingsDisclosure
              bind:open={typographyAdvancedOpen}
              bleed={true}
              testid="cloud-disclosure-typography-advanced"
              title={$locale === 'ru' ? 'Дополнительные настройки редактора' : 'Advanced editor settings'}
            >
                <div class="grid grid-cols-1 gap-4 pb-2 pt-2 sm:grid-cols-2 sm:gap-6">
                  <SelectField
                    id="cloud-pref-tabs"
                    variant="boxed"
                    label={$localizedText.settings.tabsToSpaces}
                    options={tabsSelectOptions}
                    value={$tabsToSpaces}
                    on:change={bindPrefSelect(tabsToSpaces, 'tabsToSpaces')}
                  />
                  <SelectField
                    id="cloud-pref-note-mode"
                    variant="boxed"
                    label={$localizedText.settings.noteMode}
                    options={noteModeSelectOptions}
                    value={$noteMode}
                    on:change={bindPrefSelect(noteMode, 'noteMode')}
                  />
                  <SelectField
                    id="cloud-pref-content-width"
                    variant="boxed"
                    label={$localizedText.richEditor.contentWidth}
                    options={contentWidthSelectOptions}
                    value={$contentWidth}
                    on:change={bindPrefSelect(contentWidth, 'contentWidth')}
                  />
                  <SelectField
                    id="cloud-pref-line-height"
                    variant="boxed"
                    label={$localizedText.richEditor.lineHeight}
                    options={lineHeightSelectOptions}
                    value={$lineHeight}
                    on:change={bindPrefSelect(lineHeight, 'lineHeight')}
                  />
                </div>
            </SettingsDisclosure>

            <SettingsDisclosure
              bind:open={cssOpen}
              bleed={true}
              title={$locale === 'ru' ? 'Пользовательский CSS (userstyle)' : 'Custom CSS (userstyle)'}
            >
                <div class="space-y-2 pb-2 pt-2">
                  <textarea
                    rows="5"
                    data-testid="cloud-user-css"
                    aria-label={$locale === 'ru' ? 'Пользовательский CSS' : 'Custom CSS'}
                    value={$userCss}
                    on:input={(e) => {
                      userCss.set(e.currentTarget.value);
                    }}
                    on:blur={(e) => {
                      saveCloudPreference({ userCss: e.currentTarget.value });
                    }}
                    placeholder={$locale === 'ru' ? '/* Пользовательские стили (?safemode=1 для сброса) */' : '/* Custom styles (recover with ?safemode=1) */'}
                    class="w-full rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] p-2.5 font-mono text-xs text-ink outline-none transition focus:border-ink"
                  ></textarea>
                  <div class="flex items-center justify-between gap-2 text-xs text-ink-soft">
                    <span>{$locale === 'ru' ? 'Безопасный режим: добавьте ?safemode=1 к адресу' : 'Safe mode: append ?safemode=1 to URL'}</span>
                    <Button variant="quiet" size="sm" on:click={() => { userCss.set(''); saveCloudPreference({ userCss: '' }); }}>
                      {$locale === 'ru' ? 'Сбросить' : 'Reset'}
                    </Button>
                  </div>
                </div>
            </SettingsDisclosure>
          </Card>
        </section>

        <section id="cloud-settings-data" class="scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] lg:scroll-mt-6" data-testid="cloud-settings-data">
          <Card padding="lg" class="space-y-4 !border-[var(--monos-card-border)] !bg-[var(--monos-card-bg)] [box-shadow:var(--monos-card-shadow)]">
            <div class="space-y-1">
              <h2 class="text-sm font-semibold text-ink">{$localizedText.cloud.settings.sections.data}</h2>
              <p class="text-xs leading-relaxed text-ink-soft">{$localizedText.cloud.settings.dataHint}</p>
            </div>
            <div class="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" disabled={exportBusy} loading={exportBusy} on:click={handleExport} data-testid="cloud-export-zip">
                {$localizedText.cloud.settings.exportArchive}
              </Button>
              <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" disabled={previewBusy || importBusy} loading={previewBusy} on:click={() => importInput?.click()} data-testid="cloud-import-zip-trigger">
                {$localizedText.cloud.settings.importArchive}
              </Button>
              <input
                bind:this={importInput}
                type="file"
                accept=".zip,.jex,.enex,application/zip,application/x-zip-compressed,application/x-tar,application/xml,text/xml"
                class="hidden"
                data-testid="cloud-import-zip-input"
                on:change={handleFileSelected}
              />
            </div>
            <p class="text-xs text-ink-soft">
              {$locale === 'ru' ? 'Поддерживается: Monos .zip, Joplin .jex, Evernote .enex и обычные Markdown-архивы' : 'Supports: Monos .zip, Joplin .jex, Evernote .enex, and plain Markdown ZIP archives'}
            </p>

            {#if folderList.length > 0}
              <SettingsDisclosure
                bind:open={folderExportOpen}
                bleed={true}
                testid="cloud-disclosure-folder-export"
                title={$locale === 'ru' ? 'Экспорт отдельной папки' : 'Export single folder'}
              >
                  <div class="flex flex-wrap items-center justify-end gap-2 pb-2 pt-2">
                    <div class="min-w-48 flex-1">
                      <SelectField
                        variant="boxed"
                        size="sm"
                        bind:value={selectedExportFolder}
                        aria-label={$locale === 'ru' ? 'Папка для экспорта' : 'Folder to export'}
                        options={folderList.map((f) => ({ value: f, label: f }))}
                      />
                    </div>
                    <Button variant="secondary" size="sm" class="shrink-0 normal-case tracking-normal font-medium" disabled={folderExportBusy} loading={folderExportBusy} on:click={exportSelectedFolder}>
                      {$locale === 'ru' ? 'Экспорт папки (.zip)' : 'Export folder (.zip)'}
                    </Button>
                  </div>
              </SettingsDisclosure>
            {/if}

            <SettingsDisclosure
              bind:open={offlineOcrOpen}
              bleed={true}
              testid="cloud-disclosure-offline-ocr"
              title={$locale === 'ru' ? 'Офлайн-хранилище и OCR' : 'Offline vault and OCR'}
            >
                <div class="space-y-3 pb-2 pt-2">
                  <div class="space-y-2">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div class="min-w-0 space-y-0.5">
                        <span class="block text-xs font-medium text-ink-soft">{$locale === 'ru' ? 'Офлайн-кэш заметок и вложений' : 'Offline notes and attachments cache'}</span>
                        {#if offlineStats}
                          <span class="block text-[length:var(--text-whisper)] text-ink-faint">
                            {$locale === 'ru'
                              ? `В кэше: ${offlineStats.notesCount} заметок (${formatBytes(offlineStats.storageUsedBytes)}), в очереди: ${$cloudOfflineState.pendingCount}`
                              : `Cached: ${offlineStats.notesCount} notes (${formatBytes(offlineStats.storageUsedBytes)}), pending: ${$cloudOfflineState.pendingCount}`}
                          </span>
                        {/if}
                      </div>
                      <div class="ml-auto flex flex-wrap items-center justify-end gap-2">
                        {#if $cloudOfflineState.conflictCount > 0}
                          <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => window.dispatchEvent(new CustomEvent('monos:open-offline-conflicts'))}>
                            {$localizedText.cloud.offline.reviewConflicts} ({$cloudOfflineState.conflictCount})
                          </Button>
                        {/if}
                        {#if $cloudOfflineState.pendingCount > 0}
                          <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => window.dispatchEvent(new CustomEvent('monos:sync-offline-queue'))}>
                            {$localizedText.cloud.offline.syncNow}
                          </Button>
                        {/if}
                        <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={offlineBusy} on:click={clearOfflineData}>
                          {$locale === 'ru' ? 'Очистить кэш' : 'Clear offline cache'}
                        </Button>
                        <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" disabled={offlineBusy} loading={offlineBusy} on:click={runOfflineSync}>
                          {$locale === 'ru' ? 'Сохранить для офлайна' : 'Cache vault offline'}
                        </Button>
                      </div>
                    </div>
                    {#if offlineStatus}<p class="text-xs text-ink-soft">{offlineStatus}</p>{/if}
                    {#if offlineError}<Notice tone="danger">{offlineError}</Notice>{/if}
                  </div>
                  <div class="space-y-2 border-t border-[var(--monos-hairline)] pt-3">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div class="min-w-0 space-y-0.5">
                        <span class="block text-xs font-medium text-ink-soft">{$locale === 'ru' ? 'Распознавание текста (OCR)' : 'Text recognition (OCR)'}</span>
                        {#if ocrStatus}
                          <p class="text-xs text-ink-faint">
                            {$locale === 'ru'
                              ? `PDF (${ocrStatus.available?.pdf ? 'да' : 'нет'}), изображения (${ocrStatus.available?.image ? 'да' : 'нет'}), в индексе: ${ocrStatus.indexedCount || 0}, в очереди: ${ocrStatus.pendingCount || 0}`
                              : `PDF (${ocrStatus.available?.pdf ? 'yes' : 'no'}), images (${ocrStatus.available?.image ? 'yes' : 'no'}), indexed: ${ocrStatus.indexedCount || 0}, pending: ${ocrStatus.pendingCount || 0}`}
                          </p>
                        {/if}
                      </div>
                      <Button variant="secondary" size="sm" class="ml-auto shrink-0 normal-case tracking-normal font-medium" disabled={ocrBusy} loading={ocrBusy} on:click={runOcrReindex}>
                        {$locale === 'ru' ? 'Переиндексировать OCR' : 'Reindex OCR'}
                      </Button>
                    </div>
                    {#if ocrError}<Notice tone="danger">{ocrError}</Notice>{/if}
                  </div>
                </div>
            </SettingsDisclosure>

            <SettingsDisclosure
              bind:open={healthOpen}
              bleed={true}
              testid="cloud-disclosure-health"
              title={$localizedText.cloud.settings.healthTitle}
              hint={$localizedText.cloud.settings.healthHint}
            >
              <div class="space-y-3 pb-2 pt-2" data-testid="cloud-vault-health">
                <div class="flex justify-end">
                  <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={healthLoading} on:click={loadVaultHealth} data-testid="cloud-health-refresh">
                    {$localizedText.cloud.settings.healthRefresh}
                  </Button>
                </div>
                {#if healthLoading && !healthLoaded}
                  <div class="flex justify-center py-2"><Spinner size="sm" /></div>
                {:else if healthError}
                  <Notice tone="danger">{healthError}</Notice>
                {:else if healthReport.broken.length === 0 && healthReport.orphanCount === 0 && healthReport.staleCount === 0}
                  <p class="text-xs text-ink-faint">{$localizedText.cloud.settings.healthEmpty}</p>
                {:else}
                  {#if healthReport.broken.length > 0}
                    <div class="space-y-1">
                      <div class="text-xs font-semibold text-ink-soft">{$localizedText.cloud.settings.healthBroken} ({healthReport.broken.length})</div>
                      <ul class="divide-y divide-[var(--monos-hairline)] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-xs">
                        {#each healthReport.broken as item (`${item.id}:${item.target}`)}
                          <li>
                            <button type="button" class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-surface-hover" on:click={() => openHealthNote(item)}>
                              <span class="min-w-0 truncate font-medium text-ink">{item.name}</span>
                              <span class="shrink-0 font-mono text-ink-faint">[[{item.target}]]</span>
                            </button>
                          </li>
                        {/each}
                      </ul>
                    </div>
                  {/if}
                  {#if healthReport.orphans.length > 0}
                    <div class="space-y-1">
                      <div class="text-xs font-semibold text-ink-soft">{$localizedText.cloud.settings.healthOrphans} ({healthReport.orphanCount})</div>
                      <ul class="divide-y divide-[var(--monos-hairline)] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-xs">
                        {#each healthReport.orphans as item (item.id)}
                          <li>
                            <button type="button" class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-surface-hover" on:click={() => openHealthNote(item)}>
                              <span class="min-w-0 truncate font-medium text-ink">{item.name}</span>
                              {#if item.category}<span class="shrink-0 text-ink-faint">{item.category}</span>{/if}
                            </button>
                          </li>
                        {/each}
                      </ul>
                      {#if healthReport.orphanCount > healthReport.orphans.length}
                        <p class="text-xs text-ink-faint">{$localizedText.cloud.settings.healthMore(healthReport.orphans.length, healthReport.orphanCount)}</p>
                      {/if}
                    </div>
                  {/if}
                  {#if healthReport.stale.length > 0}
                    <div class="space-y-1">
                      <div class="text-xs font-semibold text-ink-soft">{$localizedText.cloud.settings.healthStale(healthReport.staleDays)} ({healthReport.staleCount})</div>
                      <ul class="divide-y divide-[var(--monos-hairline)] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-xs">
                        {#each healthReport.stale as item (item.id)}
                          <li>
                            <button type="button" class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-surface-hover" on:click={() => openHealthNote(item)}>
                              <span class="min-w-0 truncate font-medium text-ink">{item.name}</span>
                              <span class="shrink-0 text-ink-faint">{formatMoment(item.updatedAt)}</span>
                            </button>
                          </li>
                        {/each}
                      </ul>
                      {#if healthReport.staleCount > healthReport.stale.length}
                        <p class="text-xs text-ink-faint">{$localizedText.cloud.settings.healthMore(healthReport.stale.length, healthReport.staleCount)}</p>
                      {/if}
                    </div>
                  {/if}
                {/if}
              </div>
            </SettingsDisclosure>

            {#if importPreview}
              <div class="space-y-3 rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] p-4" data-testid="cloud-import-preview">
                <h3 class="text-xs font-bold text-ink">{$localizedText.cloud.settings.importPreviewTitle}</h3>
                <p class="text-xs text-ink-soft">
                  {#if importPreview.format}<span class="font-mono font-semibold">{importPreview.format}</span>: {/if}
                  {$localizedText.cloud.settings.importPreviewSummary(
                    importPreview.notesCount ?? 0,
                    importPreview.attachmentsCount ?? 0,
                    Array.isArray(importPreview.collisions) ? importPreview.collisions.length : Number(importPreview.collisions ?? 0),
                  )}
                  {#if importPreview.relinkedCount}
                    ({$locale === 'ru' ? `ссылок исправлено: ${importPreview.relinkedCount}` : `relinked: ${importPreview.relinkedCount}`})
                  {/if}
                </p>
                <div class="flex flex-wrap justify-end gap-2">
                  <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={importBusy} on:click={cancelImport} data-testid="cloud-import-cancel">
                    {$localizedText.cloud.settings.importPreviewCancel}
                  </Button>
                  <Button variant="primary" size="sm" class="normal-case tracking-normal font-medium" disabled={importBusy} loading={importBusy} on:click={confirmImport} data-testid="cloud-import-confirm">
                    {$localizedText.cloud.settings.importPreviewConfirm}
                  </Button>
                </div>
              </div>
            {/if}

            {#if dataStatus}
              <div data-testid="cloud-data-status">
                <Notice tone="success">{dataStatus}</Notice>
              </div>
            {/if}
            {#if dataError}
              <div data-testid="cloud-data-error">
                <Notice tone="danger">{dataError}</Notice>
              </div>
            {/if}
          </Card>
        </section>

        <section id="cloud-settings-mcp" class="scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] lg:scroll-mt-6" data-testid="cloud-settings-mcp">
          <Card padding="lg" class="space-y-4 !border-[var(--monos-card-border)] !bg-[var(--monos-card-bg)] [box-shadow:var(--monos-card-shadow)]">
            <div class="space-y-1">
              <h2 class="text-sm font-semibold text-ink">{$localizedText.cloud.mcp.title}</h2>
              <p class="text-xs text-ink-soft">{$localizedText.cloud.mcp.hint}</p>
              <p class="text-xs text-ink-faint">{$localizedText.cloud.mcp.oauthModeHint}</p>
            </div>
            <div role="note" class="flex items-start gap-2.5 text-xs leading-relaxed text-ink-soft">
              <ShieldAlert size="16" strokeWidth="1.7" class="mt-0.5 shrink-0 text-ink-faint" aria-hidden="true" />
              <p>{$localizedText.cloud.mcp.security}</p>
            </div>

            {#if mcpStatus === 'loading'}
              <div class="flex min-h-24 items-center justify-center py-4"><Spinner size="sm" /></div>
            {:else if mcpStatus === 'error'}
              <div class="space-y-2">
                <Notice tone="danger">{$localizedText.cloud.mcp.loadFailed}</Notice>
                <div class="flex justify-end">
                  <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => void loadMcp()}>{$localizedText.cloud.retry}</Button>
                </div>
              </div>
            {:else if mcpStatus === 'ready'}
              {#key mcpCheckboxNonce}
                <Checkbox
                  id="cloud-mcp-enabled"
                  checked={mcp.enabled}
                  disabled={mcpBusy}
                  on:change={(event) => toggleMcp(event.target.checked)}
                >
                  {$localizedText.cloud.mcp.toggle}
                </Checkbox>
              {/key}

              <div class="space-y-3" data-testid="cloud-mcp-connection">
                <CopyField
                  boxed={true}
                  label={$localizedText.cloud.mcp.endpoint}
                  labelClass="text-xs text-ink-soft"
                  buttonClass="shrink-0 normal-case tracking-normal font-medium"
                  value={mcpUrlResolved}
                  copyLabel={$localizedText.cloud.mcp.copy}
                  copiedLabel={$localizedText.cloud.mcp.copied}
                  copied={mcpCopied === 'url'}
                  on:copy={() => copyMcp(mcpUrlResolved, 'url')}
                />

                <SettingsDisclosure
                  bind:open={mcpSnippetOpen}
                  testid="cloud-disclosure-mcp-snippet"
                  title={$localizedText.cloud.mcp.snippetLabel}
                  titleClass="text-xs font-medium text-ink-soft"
                >
                    <div class="space-y-3 pb-1 pt-2">
                      <div class="space-y-1.5">
                        <div class="flex items-center justify-between gap-2">
                          <span class="text-xs font-medium text-ink-soft">{$localizedText.cloud.mcp.snippetOAuthLabel}</span>
                          <Button variant="text" size="sm" class="normal-case tracking-normal font-medium" on:click={() => copyMcp(mcpOAuthSnippet, 'oauth-snippet')}>
                            {mcpCopied === 'oauth-snippet' ? $localizedText.cloud.mcp.copied : $localizedText.cloud.mcp.copy}
                          </Button>
                        </div>
                        <pre class="overflow-x-auto rounded-ui border border-[var(--monos-hairline)] bg-surface p-3 font-mono text-xs text-ink-soft">{mcpOAuthSnippet}</pre>
                      </div>
                      <div class="space-y-1.5">
                        <div class="flex items-center justify-between gap-2">
                          <span class="text-xs font-medium text-ink-soft">{$localizedText.cloud.mcp.snippetTokenLabel}</span>
                          <Button variant="text" size="sm" class="normal-case tracking-normal font-medium" on:click={() => copyMcp(mcpSnippet, 'snippet')}>
                            {mcpCopied === 'snippet' ? $localizedText.cloud.mcp.copied : $localizedText.cloud.mcp.copy}
                          </Button>
                        </div>
                        <pre class="overflow-x-auto rounded-ui border border-[var(--monos-hairline)] bg-surface p-3 font-mono text-xs text-ink-soft">{mcpSnippet}</pre>
                      </div>
                    </div>
                </SettingsDisclosure>

                {#if mcp.hasToken || mcp.enabled}
                  <div class="space-y-1">
                    {#if mcpIssuedToken}
                      <CopyField
                        boxed={true}
                        label={$localizedText.cloud.mcp.token}
                        labelClass="text-xs text-ink-soft"
                        hintClass="text-xs text-ink-faint"
                        buttonClass="shrink-0 normal-case tracking-normal font-medium"
                        inputTestid="cloud-mcp-token-value"
                        value={mcpIssuedToken}
                        copyLabel={$localizedText.cloud.mcp.copy}
                        copiedLabel={$localizedText.cloud.mcp.copied}
                        copied={mcpCopied === 'token'}
                        hint={$localizedText.cloud.mcp.tokenHintOnce}
                        on:copy={() => copyMcp(mcpIssuedToken, 'token')}
                      />
                    {:else}
                      <div class="text-xs text-ink-soft">{$localizedText.cloud.mcp.token}</div>
                      <FieldControl
                        variant="boxed"
                        size="sm"
                        type="text"
                        readonly
                        value={mcp.tokenPrefix ? `${mcp.tokenPrefix}••••••••` : ''}
                        aria-label={$localizedText.cloud.mcp.token}
                        data-testid="cloud-mcp-token-masked"
                        class="font-mono text-xs"
                      />
                      <p class="text-xs text-ink-faint">{$localizedText.cloud.mcp.tokenMaskedHint}</p>
                    {/if}
                  </div>

                  <div class="flex justify-end">
                    <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" disabled={mcpBusy} data-testid="cloud-mcp-renew" on:click={() => { confirmingMcpRenew = true; }}>
                      {$localizedText.cloud.mcp.renew}
                    </Button>
                  </div>
                {/if}
              </div>

              {#if mcpError}
                <Notice tone="danger">{mcpError}</Notice>
              {/if}

          <SettingsDisclosure
            bind:open={mcpOAuthOpen}
            bleed={true}
            testid="cloud-disclosure-mcp-oauth"
            title={$localizedText.cloud.mcp.oauthTitle}
            hint={$localizedText.cloud.mcp.oauthHint}
            count={mcpOAuthGrants.length}
          >
              <div class="space-y-3 pb-2 pt-3" data-testid="cloud-mcp-oauth-grants">
                {#if mcpOAuthError}
                  <div class="space-y-2">
                    <Notice tone="danger">{mcpOAuthError}</Notice>
                    <div class="flex justify-end">
                      <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => void loadMcpTokensAndAudit()}>{$localizedText.cloud.retry}</Button>
                    </div>
                  </div>
                {:else if mcpAuditLoading && mcpOAuthGrants.length === 0}
                  <div class="flex justify-center py-2"><Spinner size="sm" /></div>
                {:else if mcpOAuthGrants.length === 0}
                  <p class="text-xs text-ink-faint">{$localizedText.cloud.mcp.oauthEmpty}</p>
                {:else}
                  <ul class="divide-y divide-[var(--monos-hairline)] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)]">
                    {#each mcpOAuthGrants as grant (grant.grantId)}
                      <li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                        <div class="min-w-0 space-y-0.5">
                          <div class="flex flex-wrap items-center gap-2">
                            <span class="truncate font-semibold text-ink">{grant.clientName}</span>
                            <Badge tone="neutral">{formatScopeLabel(grant.scope)}</Badge>
                          </div>
                          <div class="text-ink-faint">
                            <span>{grant.lastUsedAt ? $localizedText.cloud.mcp.tokenLastUsed(formatMoment(grant.lastUsedAt)) : $localizedText.cloud.mcp.oauthConnected(formatMoment(grant.createdAt))}</span>
                          </div>
                        </div>
                        <div class="ml-auto shrink-0">
                          <Button variant="quiet" size="sm" disabled={mcpOAuthBusy} on:click={() => handleRevokeOAuthGrant(grant.grantId)}>
                            {$localizedText.cloud.mcp.oauthRevoke}
                          </Button>
                        </div>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </div>
          </SettingsDisclosure>

          <SettingsDisclosure
            bind:open={mcpTokensOpen}
            bleed={true}
            testid="cloud-disclosure-mcp-tokens"
            title={$localizedText.cloud.mcp.namedTokensTitle}
            hint={$localizedText.cloud.mcp.namedTokensHint}
            count={mcpTokens.length}
          >
              <div class="space-y-3 pb-2 pt-3" data-testid="cloud-mcp-named-tokens">
                {#if !mcp.enabled}
                  <p class="rounded-ui border border-[color-mix(in_srgb,var(--yellow)_40%,transparent)] bg-[color-mix(in_srgb,var(--yellow)_12%,transparent)] px-3 py-2 text-xs text-[var(--yellow-text)]" role="status" data-testid="cloud-mcp-disabled-warning">
                    {$locale === 'ru' ? 'Подключения по MCP сейчас выключены: включите переключатель выше, иначе созданные токены вернут 401' : 'MCP connections are currently turned off: enable the toggle above or new tokens will return 401'}
                  </p>
                {/if}
                <form class="flex flex-wrap items-end justify-end gap-2" on:submit|preventDefault={handleCreateNamedToken}>
                  <div class="min-w-44 flex-1">
                    <TextField
                      id="cloud-mcp-token-name"
                      variant="boxed"
                      size="sm"
                      label={$localizedText.cloud.mcp.tokenNameLabel}
                      placeholder={$localizedText.cloud.mcp.tokenNamePlaceholder}
                      bind:value={mcpNewTokenName}
                      disabled={mcpTokenBusy}
                      data-testid="cloud-mcp-token-name"
                    />
                  </div>
                  <div class="w-56">
                    <SelectField
                      id="cloud-mcp-token-scope"
                      variant="boxed"
                      size="sm"
                      label={$localizedText.cloud.mcp.scopeLabel}
                      options={mcpScopeOptions}
                      value={mcpNewTokenScope}
                      disabled={mcpTokenBusy}
                      on:change={(e) => { mcpNewTokenScope = e.detail?.value ?? e.target?.value ?? 'full'; }}
                    />
                  </div>
                  <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" type="submit" disabled={mcpTokenBusy || !mcpNewTokenName.trim()} loading={mcpTokenBusy} data-testid="cloud-mcp-token-create">
                    {$localizedText.cloud.mcp.createToken}
                  </Button>
                </form>
                {#if mcpNewTokenSecret}
                  <div class="space-y-1 rounded-ui border border-[var(--monos-hairline)] bg-surface p-3" data-testid="cloud-mcp-named-secret">
                    <div class="flex gap-2">
                      <FieldControl variant="boxed" size="sm" type="text" readonly value={mcpNewTokenSecret} aria-label={$localizedText.cloud.mcp.token} class="font-mono text-xs" />
                      <Button variant="text" size="sm" class="shrink-0 normal-case tracking-normal font-medium" on:click={() => copyMcp(mcpNewTokenSecret, 'named')}>
                        {mcpCopied === 'named' ? $localizedText.cloud.mcp.copied : $localizedText.cloud.mcp.copy}
                      </Button>
                    </div>
                    <p class="text-xs text-ink-faint">{$localizedText.cloud.mcp.tokenHintOnce}</p>
                  </div>
                {/if}
                {#if mcpTokensError}
                  <div class="space-y-2">
                    <Notice tone="danger">{mcpTokensError}</Notice>
                    <div class="flex justify-end">
                      <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => void loadMcpTokensAndAudit()}>{$localizedText.cloud.retry}</Button>
                    </div>
                  </div>
                {:else if mcpAuditLoading && mcpTokens.length === 0}
                  <div class="flex justify-center py-2"><Spinner size="sm" /></div>
                {:else if mcpTokens.length === 0}
                  <p class="text-xs text-ink-faint">{$localizedText.cloud.mcp.noTokens}</p>
                {:else}
                  <ul class="divide-y divide-[var(--monos-hairline)] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)]">
                    {#each mcpTokens as tok (tok.id)}
                      <li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                        <div class="min-w-0 space-y-0.5">
                          <div class="flex flex-wrap items-center gap-2">
                            <span class="truncate font-semibold text-ink">{tok.name}</span>
                            <Badge tone="neutral">{formatScopeLabel(tok.scopes)}</Badge>
                          </div>
                          <div class="text-ink-faint">
                            <span class="font-mono">{tok.tokenPrefix}••••</span>
                            <span class="ml-2">{tok.lastUsedAt ? $localizedText.cloud.mcp.tokenLastUsed(formatMoment(tok.lastUsedAt)) : $localizedText.cloud.mcp.tokenNeverUsed}</span>
                          </div>
                        </div>
                        <div class="ml-auto shrink-0">
                          <Button variant="quiet" size="sm" disabled={mcpTokenBusy} on:click={() => handleRevokeNamedToken(tok.id)}>
                            {$localizedText.cloud.mcp.revokeToken}
                          </Button>
                        </div>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </div>
          </SettingsDisclosure>

          <SettingsDisclosure
            bind:open={mcpAuditOpen}
            testid="cloud-disclosure-mcp-audit"
            title={$localizedText.cloud.mcp.auditTitle}
            hint={$localizedText.cloud.mcp.auditHint}
            count={mcpAudit.length}
          >
              <div class="space-y-2 pb-2 pt-3" data-testid="cloud-mcp-audit">
                <div class="flex justify-end">
                  <Button variant="quiet" size="sm" disabled={mcpAuditLoading} on:click={loadMcpTokensAndAudit}>
                    {$localizedText.cloud.mcp.auditRefresh}
                  </Button>
                </div>
                {#if mcpAuditError}
                  <div class="space-y-2">
                    <Notice tone="danger">{mcpAuditError}</Notice>
                    <div class="flex justify-end">
                      <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => void loadMcpTokensAndAudit()}>{$localizedText.cloud.retry}</Button>
                    </div>
                  </div>
                {:else if mcpAuditLoading && mcpAudit.length === 0}
                  <div class="flex justify-center py-2"><Spinner size="sm" /></div>
                {:else if mcpAudit.length === 0}
                  <p class="text-xs text-ink-faint">{$localizedText.cloud.mcp.auditEmpty}</p>
                {:else}
                  <ul class="max-h-56 divide-y divide-[var(--monos-hairline)] overflow-y-auto rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-xs">
                    {#each mcpAudit as row (row.id)}
                      <li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <div class="min-w-0">
                          <span class="font-mono text-ink">{row.toolName || row.method}</span>
                          {#if row.tokenName}
                            <span class="ml-2 text-ink-faint">({row.tokenName})</span>
                          {/if}
                        </div>
                        <div class="flex shrink-0 items-center gap-2">
                          <Badge tone={row.status === 'ok' ? 'neutral' : 'danger'}>{row.status === 'ok' ? $localizedText.cloud.mcp.auditOk : $localizedText.cloud.mcp.auditError}</Badge>
                          <span class="text-ink-faint">{formatMoment(row.createdAt)}</span>
                        </div>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </div>
          </SettingsDisclosure>

              <a
                href="https://github.com/aa-blinov/monos/blob/master/docs/MCP.md"
                target="_blank"
                rel="noreferrer"
                class="inline-block text-xs text-ink-soft underline hover:text-ink"
              >{$localizedText.cloud.mcp.docs}</a>
            {/if}

            {#if confirmingMcpRenew}
              <ConfirmModal
                danger={true}
                title={$localizedText.cloud.mcp.renewTitle}
                message={$localizedText.cloud.mcp.renewMessage}
                confirmLabel={$localizedText.cloud.mcp.renewAction}
                on:confirm={renewMcpToken}
                on:cancel={() => { confirmingMcpRenew = false; }}
              />
            {/if}

            <SettingsDisclosure
              bind:open={clipperOpen}
              bleed={true}
              wrapperTestid="cloud-clipper-section"
              testid="cloud-disclosure-clipper"
              title={$localizedText.settings?.clipper || 'Web Clipper'}
            >
                <div class="space-y-2 pb-2 pt-2">
                  <p class="text-xs text-ink-soft">
                    {$locale === 'ru'
                      ? `Подключите расширение Monos Web Clipper и укажите адрес ${typeof window !== 'undefined' ? window.location.origin : ''} и токен ниже`
                      : `Connect the Monos Web Clipper extension using ${typeof window !== 'undefined' ? window.location.origin : ''} and a token below`}
                  </p>
                  <div class="flex flex-wrap items-center justify-end gap-2">
                    <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" disabled={clipperBusy} loading={clipperBusy} on:click={createClipperToken}>
                      {$locale === 'ru' ? 'Создать токен Web Clipper' : 'Create Web Clipper token'}
                    </Button>
                  </div>
                  {#if clipperToken}
                    <CopyField
                      boxed={true}
                      ariaLabel={$locale === 'ru' ? 'Токен Web Clipper' : 'Web Clipper token'}
                      hintClass="text-xs text-ink-faint"
                      buttonClass="shrink-0 normal-case tracking-normal font-medium"
                      value={clipperToken}
                      copyLabel={$localizedText.cloud.mcp.copy}
                      copiedLabel={$localizedText.cloud.mcp.copied}
                      copied={mcpCopied === 'clipper'}
                      hint={$localizedText.cloud.mcp.tokenHintOnce}
                      on:copy={() => copyMcp(clipperToken, 'clipper')}
                    />
                  {/if}
                  {#if clipperError}<Notice tone="danger">{clipperError}</Notice>{/if}
                </div>
            </SettingsDisclosure>

            <SettingsDisclosure
              bind:open={emailOpen}
              wrapperTestid="cloud-email-section"
              testid="cloud-disclosure-email"
              title="Email-to-Note"
            >
                <div class="space-y-2 pb-2 pt-2">
                  {#key emailCheckboxNonce}
                    <Checkbox id="cloud-email-enabled" checked={emailCfg.enabled} disabled={emailBusy} on:change={(e) => saveEmailConfig(e.target.checked)}>
                      {$locale === 'ru' ? 'Принимать входящие письма' : 'Accept inbound emails'}
                    </Checkbox>
                  {/key}
                  <div class="flex flex-wrap items-end justify-end gap-2">
                    <div class="min-w-44 flex-1">
                      <TextField
                        id="cloud-email-folder"
                        variant="boxed"
                        size="sm"
                        label={$locale === 'ru' ? 'Папка для писем' : 'Destination folder'}
                        bind:value={emailCfg.folder}
                        placeholder="Inbox"
                      />
                    </div>
                    <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
                      <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={emailBusy} on:click={() => { confirmingEmailRotate = true; }}>
                        {$locale === 'ru' ? 'Новый токен' : 'Rotate webhook'}
                      </Button>
                      <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" disabled={emailBusy} on:click={() => saveEmailConfig(emailCfg.enabled)}>
                        {$locale === 'ru' ? 'Сохранить' : 'Save'}
                      </Button>
                    </div>
                  </div>
                  {#if emailCfg.webhookUrl}
                    <CopyField
                      boxed={true}
                      ariaLabel={$locale === 'ru' ? 'Адрес вебхука Email-to-Note' : 'Inbound email webhook URL'}
                      hintClass="text-xs text-ink-faint"
                      buttonClass="shrink-0 normal-case tracking-normal font-medium"
                      value={emailCfg.webhookUrl}
                      copyLabel={$localizedText.cloud.mcp.copy}
                      copiedLabel={$localizedText.cloud.mcp.copied}
                      copied={mcpCopied === 'email'}
                      hint={$localizedText.cloud.mcp.tokenHintOnce}
                      on:copy={() => copyMcp(emailCfg.webhookUrl, 'email')}
                    />
                  {:else if emailCfg.tokenPrefix}
                    <p class="font-mono text-xs text-ink-soft">{$locale === 'ru' ? 'Токен' : 'Token'}: {emailCfg.tokenPrefix}… ({emailCfg.webhookBase}/&lt;token&gt;)</p>
                  {/if}
                  {#if emailStatus}<p class="text-xs text-ink-soft">{emailStatus}</p>{/if}
                  {#if emailError}<Notice tone="danger">{emailError}</Notice>{/if}
                </div>
            </SettingsDisclosure>
            {#if confirmingEmailRotate}
              <ConfirmModal
                danger={true}
                title={$locale === 'ru' ? 'Обновить токен Email-to-Note?' : 'Rotate Email-to-Note webhook?'}
                message={$locale === 'ru' ? 'Старый адрес вебхука перестанет принимать письма' : 'The previous webhook URL will stop accepting emails'}
                confirmLabel={$locale === 'ru' ? 'Обновить' : 'Rotate'}
                on:confirm={rotateEmailToken}
                on:cancel={() => { confirmingEmailRotate = false; }}
              />
            {/if}
          </Card>
        </section>

        <section id="cloud-settings-account" class="scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] lg:scroll-mt-6" data-testid="cloud-settings-account">
          <Card padding="lg" class="space-y-4 !border-[var(--monos-card-border)] !bg-[var(--monos-card-bg)] [box-shadow:var(--monos-card-shadow)]">
            <h2 class="text-sm font-semibold text-ink">{$localizedText.cloud.settings.sections.account}</h2>
            {#if user}
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex min-w-0 items-center gap-3">
                  <Avatar name={user.email} size="md" />
                  <div class="min-w-0 space-y-1">
                    <p class="truncate text-sm font-semibold text-ink" data-testid="cloud-account-email">{user.email}</p>
                    <span data-testid="cloud-account-role">
                      <Badge tone={isOwner ? 'accent' : 'neutral'} dot={isOwner}>{roleLabel}</Badge>
                    </span>
                  </div>
                </div>
                <Button variant="secondary" size="sm" class="shrink-0 normal-case tracking-normal font-medium" disabled={logoutBusy} loading={logoutBusy} on:click={handleLogout} data-testid="cloud-settings-logout">
                  {$localizedText.cloud.logout}
                </Button>
              </div>
              {#if logoutError}
                <Notice tone="danger">{logoutError}</Notice>
              {/if}
            {/if}

            <SettingsDisclosure
              bind:open={passwordOpen}
              testid="cloud-disclosure-password"
              title={$localizedText.cloud.settings.passwordTitle}
            >
                <form class="space-y-3 pb-2 pt-3" on:submit|preventDefault={handleChangePassword} data-testid="cloud-password-form">
                  <div class="grid items-end gap-3 md:grid-cols-3">
                    <PasswordField id="cloud-pw-current" variant="boxed" size="sm" label={$localizedText.cloud.settings.currentPassword} showLabel={$localizedText.cloud.showPassword} bind:value={currentPassword} disabled={passwordBusy} autocomplete="current-password" />
                    <PasswordField id="cloud-pw-new" variant="boxed" size="sm" label={$localizedText.cloud.settings.newPassword} showLabel={$localizedText.cloud.showPassword} bind:value={newPassword} disabled={passwordBusy} autocomplete="new-password" />
                    <PasswordField id="cloud-pw-confirm" variant="boxed" size="sm" label={$localizedText.cloud.settings.confirmPassword} showLabel={$localizedText.cloud.showPassword} bind:value={confirmNewPassword} disabled={passwordBusy} autocomplete="new-password" />
                  </div>
                  <div class="flex flex-wrap items-center justify-between gap-3">
                    <Checkbox id="cloud-pw-revoke-others" bind:checked={revokeOthersOnPassword} disabled={passwordBusy}>
                      {$localizedText.cloud.settings.revokeOtherSessions}
                    </Checkbox>
                    <div class="ml-auto flex justify-end">
                      <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" type="submit" disabled={passwordBusy || !currentPassword || !newPassword || !confirmNewPassword} loading={passwordBusy} data-testid="cloud-password-submit">
                        {$localizedText.cloud.settings.passwordSubmit}
                      </Button>
                    </div>
                  </div>
                  {#if passwordStatus}
                    <Notice tone="success">{passwordStatus}</Notice>
                  {/if}
                  {#if passwordError}
                    <Notice tone="danger">{passwordError}</Notice>
                  {/if}
                </form>
            </SettingsDisclosure>

            <SettingsDisclosure
              bind:open={sessionsOpen}
              testid="cloud-disclosure-sessions"
              title={$localizedText.cloud.settings.sessionsTitle}
              hint={$localizedText.cloud.settings.sessionsHint}
              count={sessions.length}
            >
                <div class="space-y-3 pb-2 pt-3" data-testid="cloud-sessions-section">
                  {#if sessions.length > 1}
                    <div class="flex justify-end">
                      <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={sessionsBusy} on:click={() => { confirmingRevokeOthers = true; }} data-testid="cloud-sessions-revoke-others">
                        {$localizedText.cloud.settings.sessionRevokeOthers}
                      </Button>
                    </div>
                  {/if}
                  {#if sessionsLoading && sessions.length === 0}
                    <div class="flex justify-center py-2"><Spinner size="sm" /></div>
                  {:else if sessions.length === 0 && !sessionsError}
                    <p class="text-xs text-ink-faint">{$localizedText.cloud.settings.sessionsEmpty}</p>
                  {:else if sessions.length > 0}
                    <ul class="divide-y divide-[var(--monos-hairline)] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-xs">
                      {#each sessions as sess (sess.id)}
                        <li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                          <div class="min-w-0">
                            <div class="flex flex-wrap items-center gap-2">
                              <span class="font-semibold text-ink">{describeUserAgent(sess.userAgent)}</span>
                              {#if sess.current}
                                <Badge tone="accent">{$localizedText.cloud.settings.sessionCurrent}</Badge>
                              {/if}
                            </div>
                            {#if sess.lastSeenAt}
                              <div class="text-ink-faint">{$localizedText.cloud.settings.sessionLastSeen(formatMoment(sess.lastSeenAt))}</div>
                            {/if}
                          </div>
                          {#if !sess.current}
                            <Button variant="quiet" size="sm" disabled={sessionsBusy} on:click={() => handleRevokeSession(sess.id)}>
                              {$localizedText.cloud.settings.sessionRevoke}
                            </Button>
                          {/if}
                        </li>
                      {/each}
                    </ul>
                  {/if}
                  {#if sessionsStatus}
                    <Notice tone="success">{sessionsStatus}</Notice>
                  {/if}
                  {#if sessionsError}
                    <div class="space-y-2">
                      <Notice tone="danger">{sessionsError}</Notice>
                      <div class="flex justify-end">
                        <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => void loadSessions()}>{$localizedText.cloud.retry}</Button>
                      </div>
                    </div>
                  {/if}
                </div>
            </SettingsDisclosure>

            {#if confirmingRevokeOthers}
              <ConfirmModal
                danger={true}
                title={$localizedText.cloud.settings.sessionRevokeOthers}
                message={$locale === 'ru' ? 'Вы выйдете на всех остальных устройствах и в браузерах' : 'You will be signed out on all other devices and browsers'}
                confirmLabel={$localizedText.cloud.settings.sessionRevokeOthers}
                on:confirm={() => { confirmingRevokeOthers = false; void handleRevokeOthers(); }}
                on:cancel={() => { confirmingRevokeOthers = false; }}
              />
            {/if}

            {#if isOwner}
              <SettingsDisclosure
                bind:open={usersOpen}
                testid="cloud-disclosure-users"
                title={$localizedText.cloud.settings.usersTitle}
                hint={$localizedText.cloud.settings.usersHint}
                count={adminUsers.length + adminInvitations.length}
              >
                  <div class="space-y-4 pb-2 pt-3" data-testid="cloud-admin-users">
                    <form class="space-y-3" on:submit|preventDefault={handleInvite} data-testid="cloud-invite-form">
                      <p class="text-xs text-ink-soft">{$localizedText.cloud.settings.inviteHint}</p>
                      <div class="flex flex-wrap items-end justify-end gap-2">
                        <div class="min-w-56 flex-1">
                          <TextField
                            id="cloud-invite-email"
                            type="email"
                            variant="boxed"
                            size="sm"
                            label={$localizedText.cloud.inviteEmailLabel}
                            bind:value={inviteEmail}
                            disabled={inviteBusy}
                            data-testid="cloud-invite-email"
                          />
                        </div>
                        <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" type="submit" disabled={inviteBusy || !inviteEmail.trim()} loading={inviteBusy} data-testid="cloud-invite-submit">
                          {$localizedText.cloud.inviteSend}
                        </Button>
                      </div>
                      {#if inviteStatus}
                        <div data-testid="cloud-invite-status">
                          <Notice tone="success">{inviteStatus}</Notice>
                        </div>
                      {/if}
                      {#if inviteError}
                        <div data-testid="cloud-invite-error">
                          <Notice tone="danger">{inviteError}</Notice>
                        </div>
                      {/if}
                    </form>

                    <div class="space-y-2">
                      <div class="text-xs font-semibold text-ink-soft">{$localizedText.cloud.settings.pendingInvites}</div>
                      {#if adminLoading && adminInvitations.length === 0 && adminUsers.length === 0}
                        <div class="flex justify-center py-2"><Spinner size="sm" /></div>
                      {:else if adminInvitations.length === 0 && !adminError}
                        <p class="text-xs text-ink-faint">{$localizedText.cloud.settings.noPendingInvites}</p>
                      {:else if adminInvitations.length > 0}
                        <ul class="divide-y divide-[var(--monos-hairline)] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-xs">
                          {#each adminInvitations as inv (inv.id)}
                            <li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                              <div class="min-w-0">
                                <div class="truncate font-semibold text-ink">{inv.email}</div>
                                <div class="text-ink-faint">{$localizedText.cloud.settings.inviteExpires(formatMoment(inv.expiresAt))}</div>
                              </div>
                              <Button variant="quiet" size="sm" disabled={adminBusy} on:click={() => handleRevokeInvite(inv.id)}>
                                {$localizedText.cloud.settings.inviteRevoke}
                              </Button>
                            </li>
                          {/each}
                        </ul>
                      {/if}
                    </div>

                    {#if adminUsers.length > 0}
                      <div class="space-y-2">
                        <div class="text-xs font-semibold text-ink-soft">{$localizedText.cloud.settings.membersLabel}</div>
                        <ul class="divide-y divide-[var(--monos-hairline)] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-xs">
                          {#each adminUsers as member (member.id)}
                            <li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                              <div class="min-w-0 space-y-0.5">
                                <div class="truncate font-semibold text-ink">{member.email}</div>
                                <div class="flex flex-wrap items-center gap-1.5">
                                  <Badge tone={member.role === 'owner' ? 'accent' : 'neutral'}>{member.role === 'owner' ? $localizedText.cloud.settings.roleOwner : $localizedText.cloud.settings.roleMember}</Badge>
                                  {#if member.disabledAt}
                                    <Badge tone="danger">{$localizedText.cloud.settings.statusDisabled}</Badge>
                                  {:else if member.verifiedAt}
                                    <Badge tone="neutral">{$localizedText.cloud.settings.statusActive}</Badge>
                                  {:else}
                                    <Badge tone="neutral">{$localizedText.cloud.settings.statusUnverified}</Badge>
                                  {/if}
                                </div>
                              </div>
                              {#if member.role !== 'owner' && member.id !== user?.id}
                                <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={adminBusy} on:click={() => { if (member.disabledAt) void handleToggleUserDisabled(member); else pendingDisableMember = member; }}>
                                  {member.disabledAt ? $localizedText.cloud.settings.enableMember : $localizedText.cloud.settings.disableMember}
                                </Button>
                              {/if}
                            </li>
                          {/each}
                        </ul>
                      </div>
                    {/if}
                    {#if adminError}
                      <div class="space-y-2">
                        <Notice tone="danger">{adminError}</Notice>
                        <div class="flex justify-end">
                          <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={() => void loadAdmin()}>{$localizedText.cloud.retry}</Button>
                        </div>
                      </div>
                    {/if}
                  </div>
              </SettingsDisclosure>
            {/if}

            {#if pendingDisableMember}
              <ConfirmModal
                danger={true}
                title={$localizedText.cloud.settings.disableMember}
                message={pendingDisableMember.email}
                confirmLabel={$localizedText.cloud.settings.disableMember}
                on:confirm={() => { const member = pendingDisableMember; pendingDisableMember = null; void handleToggleUserDisabled(member); }}
                on:cancel={() => { pendingDisableMember = null; }}
              />
            {/if}

            <SettingsDisclosure
              bind:open={pushOpen}
              wrapperTestid="cloud-push-section"
              testid="cloud-disclosure-push"
              title={$locale === 'ru' ? 'Push-уведомления о сроках' : 'Web Push Reminders'}
            >
                <div class="space-y-2 pb-2 pt-2">
                  {#if !pushSupported}
                    <Notice tone="info">
                      {$locale === 'ru'
                        ? 'Этот браузер не поддерживает Web Push уведомления'
                        : 'This browser does not support Web Push notifications'}
                    </Notice>
                  {:else}
                    <div class="flex flex-wrap items-center justify-end gap-2">
                      {#if pushSubscribed}
                        <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={pushBusy} on:click={sendPushTest}>
                          {$locale === 'ru' ? 'Тестовое уведомление' : 'Send test'}
                        </Button>
                      {/if}
                      <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" disabled={pushBusy} loading={pushBusy} on:click={togglePushSubscription}>
                        {pushSubscribed
                          ? ($locale === 'ru' ? 'Отключить уведомления' : 'Disable notifications')
                          : ($locale === 'ru' ? 'Включить уведомления' : 'Enable notifications')}
                      </Button>
                    </div>
                  {/if}
                  {#if pushStatus}<p class="text-xs text-ink-soft">{pushStatus}</p>{/if}
                  {#if pushError}<Notice tone="danger">{pushError}</Notice>{/if}
                </div>
            </SettingsDisclosure>

            <SettingsDisclosure
              bind:open={mfaOpen}
              wrapperTestid="cloud-mfa-section"
              testid="cloud-disclosure-mfa"
              title={$locale === 'ru' ? 'Двухфакторная защита (2FA)' : 'Two-factor authentication (2FA)'}
            >
              <svelte:fragment slot="badge">
                {#if mfaStatus.totpEnabled}
                  <Badge tone="accent">{$locale === 'ru' ? 'Включена' : 'Enabled'}</Badge>
                {/if}
              </svelte:fragment>
              <div class="space-y-3 pb-2 pt-2">
                {#if !mfaStatus.totpEnabled && !mfaSetup}
                  <p class="text-xs text-ink-soft">
                    {$locale === 'ru'
                      ? 'Защитите вход одноразовым 6-значным кодом (Google Authenticator, 1Password, Authy)'
                      : 'Protect sign-in with a 6-digit authenticator code (1Password, Authy, Google Authenticator)'}
                  </p>
                  <form class="flex flex-wrap items-end gap-2" on:submit|preventDefault={handleStartTotpSetup}>
                    <div class="min-w-44 flex-1">
                      <PasswordField id="cloud-mfa-setup-pw" variant="boxed" size="sm" label={$locale === 'ru' ? 'Текущий пароль' : 'Current password'} showLabel={$localizedText.cloud.showPassword} autocomplete="current-password" bind:value={mfaPassword} />
                    </div>
                    <Button variant="secondary" size="sm" type="submit" class="normal-case tracking-normal font-medium" disabled={mfaBusy || !mfaPassword} loading={mfaBusy}>
                      {$locale === 'ru' ? 'Настроить 2FA' : 'Set up 2FA'}
                    </Button>
                  </form>
                {:else if mfaSetup}
                  <div class="flex flex-wrap items-start gap-4">
                    <div class="shrink-0 overflow-hidden rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] p-2">
                      {@html mfaSetup.qrSvg}
                    </div>
                    <div class="min-w-48 flex-1 space-y-2">
                      <CopyField
                        boxed={true}
                        label={$locale === 'ru' ? 'Секрет для ручного ввода' : 'Manual setup key'}
                        labelClass="text-xs text-ink-soft"
                        buttonClass="shrink-0 normal-case tracking-normal font-medium"
                        value={mfaSetup.secret}
                        copyLabel={$localizedText.cloud.mcp.copy}
                        copiedLabel={$localizedText.cloud.mcp.copied}
                        copied={mcpCopied === 'totp-secret'}
                        on:copy={() => copyMcp(mfaSetup.secret, 'totp-secret')}
                      />
                      <form class="flex flex-wrap items-end gap-2" on:submit|preventDefault={handleEnableTotp}>
                        <div class="min-w-36 flex-1">
                          <TextField id="cloud-mfa-setup-code" variant="boxed" size="sm" label={$locale === 'ru' ? 'Код из приложения' : 'Authenticator code'} placeholder="123456" bind:value={mfaVerifyCode} autocomplete="one-time-code" />
                        </div>
                        <Button variant="primary" size="sm" type="submit" disabled={mfaBusy || !mfaVerifyCode.trim()} loading={mfaBusy}>
                          {$locale === 'ru' ? 'Подтвердить' : 'Enable'}
                        </Button>
                      </form>
                    </div>
                  </div>
                {:else}
                  <p class="text-xs text-ink-soft">
                    {$locale === 'ru'
                      ? `Осталось резервных кодов: ${mfaStatus.recoveryCodesRemaining}`
                      : `Recovery codes remaining: ${mfaStatus.recoveryCodesRemaining}`}
                  </p>
                  <div class="grid gap-2 sm:grid-cols-2">
                    <PasswordField id="cloud-mfa-pw" variant="boxed" size="sm" label={$locale === 'ru' ? 'Текущий пароль' : 'Current password'} showLabel={$localizedText.cloud.showPassword} bind:value={mfaPassword} />
                    <TextField id="cloud-mfa-manage-code" variant="boxed" size="sm" label={$locale === 'ru' ? 'Код 2FA или резервный' : '2FA or recovery code'} bind:value={mfaVerifyCode} />
                  </div>
                  <div class="flex flex-wrap justify-end gap-2">
                    <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={mfaBusy || !mfaPassword || !mfaVerifyCode.trim()} on:click={handleRegenerateRecovery}>
                      {$locale === 'ru' ? 'Новые резервные коды' : 'Regenerate codes'}
                    </Button>
                    <Button variant="danger" size="sm" class="normal-case tracking-normal font-medium" disabled={mfaBusy || !mfaPassword || !mfaVerifyCode.trim()} on:click={handleDisableTotp}>
                      {$locale === 'ru' ? 'Отключить 2FA' : 'Disable 2FA'}
                    </Button>
                  </div>
                {/if}
                {#if mfaRecoveryCodes.length > 0}
                  <div class="space-y-1.5 rounded-ui border border-[var(--monos-hairline)] bg-surface p-3" data-testid="cloud-mfa-recovery-codes">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-xs font-semibold text-ink">{$locale === 'ru' ? 'Резервные коды (сохраните один раз)' : 'Recovery codes (save once)'}</span>
                      <Button variant="text" size="sm" on:click={() => copyMcp(mfaRecoveryCodes.join('\n'), 'totp-codes')}>
                        {mcpCopied === 'totp-codes' ? $localizedText.cloud.mcp.copied : $localizedText.cloud.mcp.copy}
                      </Button>
                    </div>
                    <div class="grid grid-cols-2 gap-1 font-mono text-xs text-ink">
                      {#each mfaRecoveryCodes as rc}<span>{rc}</span>{/each}
                    </div>
                  </div>
                {/if}
                {#if mfaStatusMsg}<Notice tone="success">{mfaStatusMsg}</Notice>{/if}
                {#if mfaError}<Notice tone="danger">{mfaError}</Notice>{/if}
              </div>
            </SettingsDisclosure>

            <SettingsDisclosure
              bind:open={passkeysOpen}
              wrapperTestid="cloud-passkeys-section"
              testid="cloud-disclosure-passkeys"
              title="Passkeys (WebAuthn)"
              count={passkeys.length}
            >
              <div class="space-y-3 pb-2 pt-2">
                {#if passkeysSupported || passkeys.length > 0}
                  <p class="text-xs text-ink-soft">
                    {$locale === 'ru'
                      ? 'Чтобы добавить или удалить ключ, подтвердите, что это вы'
                      : 'To add or remove a key, confirm it is you'}
                  </p>
                  <div class="grid gap-2 sm:grid-cols-2">
                    <PasswordField id="cloud-passkey-pw" variant="boxed" size="sm" label={$locale === 'ru' ? 'Текущий пароль' : 'Current password'} showLabel={$localizedText.cloud.showPassword} autocomplete="current-password" bind:value={passkeyPassword} />
                    {#if mfaStatus.totpEnabled}
                      <TextField id="cloud-passkey-code" variant="boxed" size="sm" label={$locale === 'ru' ? 'Код 2FA или резервный' : '2FA or recovery code'} autocomplete="one-time-code" bind:value={passkeyCode} />
                    {/if}
                  </div>
                {/if}
                {#if !passkeysSupported}
                  <Notice tone="info">{$locale === 'ru' ? 'Этот браузер не поддерживает Passkeys' : 'This browser does not support Passkeys'}</Notice>
                {:else}
                  <form class="flex flex-wrap items-end gap-2" on:submit|preventDefault={handleAddPasskey}>
                    <div class="min-w-44 flex-1">
                      <TextField id="cloud-passkey-name" variant="boxed" size="sm" label={$locale === 'ru' ? 'Название ключа' : 'Passkey label'} placeholder={$locale === 'ru' ? 'Например, MacBook или телефон' : 'e.g. MacBook or phone'} bind:value={passkeyName} />
                    </div>
                    <Button variant="secondary" size="sm" type="submit" disabled={passkeyBusy || !passkeyProofReady} loading={passkeyBusy}>
                      {$locale === 'ru' ? 'Добавить Passkey' : 'Add Passkey'}
                    </Button>
                  </form>
                {/if}
                {#if passkeys.length > 0}
                  <ul class="divide-y divide-[var(--monos-hairline)] rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-primary)] text-xs">
                    {#each passkeys as pk (pk.id)}
                      <li class="flex items-center justify-between gap-2 px-3 py-2">
                        <div class="min-w-0">
                          <div class="truncate font-semibold text-ink">{pk.name || 'Passkey'}</div>
                          <div class="text-ink-faint">{formatMoment(pk.lastUsedAt || pk.createdAt)}</div>
                        </div>
                        <Button variant="text" size="sm" class="!text-[var(--red-text)]" disabled={passkeyBusy || !passkeyProofReady} on:click={() => handleDeletePasskey(pk.id)}>
                          {$locale === 'ru' ? 'Удалить' : 'Remove'}
                        </Button>
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if passkeyStatus}<Notice tone="success">{passkeyStatus}</Notice>{/if}
                {#if passkeyError}<Notice tone="danger">{passkeyError}</Notice>{/if}
              </div>
            </SettingsDisclosure>

            <SettingsDisclosure
              bind:open={e2eeOpen}
              wrapperTestid="cloud-e2ee-section"
              testid="cloud-disclosure-e2ee"
              title={$locale === 'ru' ? 'Сквозное шифрование (E2EE)' : 'Zero-Knowledge E2EE'}
            >
              <svelte:fragment slot="badge">
                {#if $e2eeSession.unlocked}
                  <Badge tone="accent">{$locale === 'ru' ? 'Разблокирован' : 'Unlocked'}</Badge>
                {/if}
              </svelte:fragment>
                <div class="space-y-3 pb-2 pt-2">
                  <p class="text-xs text-ink-soft">
                    {$locale === 'ru'
                      ? 'Шифрует заметки и их вложения прямо в браузере (PBKDF2 + AES-256-GCM). Расшифрованный поиск работает только в памяти браузера'
                      : 'Encrypts notes and attachments in your browser (PBKDF2 + AES-256-GCM). Decrypted search runs strictly in browser memory'}
                  </p>
                  {#if $e2eeSession.unlocked}
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div class="flex flex-wrap items-center gap-2">
                        <Badge tone="accent">{$locale === 'ru' ? 'Разблокирован' : 'Unlocked'} ({$e2eeSession.fingerprint})</Badge>
                        <Checkbox id="cloud-e2ee-auto" checked={$e2eeSession.autoEncrypt} disabled={e2eeBusy} on:change={(e) => setE2eeAutoEncrypt(e.target.checked)}>
                          {$locale === 'ru' ? 'Шифровать новые заметки' : 'Auto-encrypt new notes'}
                        </Checkbox>
                      </div>
                      <div class="ml-auto flex flex-wrap items-center justify-end gap-2">
                        <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={e2eeBusy} on:click={() => { lockE2eeSession(); e2eeStatus = ''; }}>
                          {$locale === 'ru' ? 'Заблокировать' : 'Lock key'}
                        </Button>
                        <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={e2eeBusy} on:click={() => { e2eeRotateOpen = !e2eeRotateOpen; e2eeRenewOpen = false; }}>
                          {$locale === 'ru' ? 'Сменить фразу' : 'Rotate passphrase'}
                        </Button>
                        <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={e2eeBusy} loading={e2eeBusyAction === 'keyring'} on:click={handleCreateE2eeRecovery}>
                          {$locale === 'ru' ? 'Ключ восстановления' : 'Recovery key'}
                        </Button>
                        <Button variant="quiet" size="sm" class="normal-case tracking-normal font-medium" disabled={e2eeBusy} loading={e2eeBusyAction === 'decrypt'} on:click={() => { confirmingE2eeAction = 'decrypt'; }}>
                          {$locale === 'ru' ? 'Расшифровать все' : 'Decrypt all notes'}
                        </Button>
                        <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" disabled={e2eeBusy} loading={e2eeBusyAction === 'encrypt'} on:click={() => { confirmingE2eeAction = 'encrypt'; }}>
                          {$locale === 'ru' ? 'Зашифровать все' : 'Encrypt all notes'}
                        </Button>
                      </div>
                    </div>
                    {#if e2eeRecoveryKeyShown}
                      <CopyField
                        boxed={true}
                        label={$locale === 'ru' ? 'Ключ восстановления E2EE (сохраните один раз)' : 'E2EE recovery key (save once)'}
                        labelClass="text-xs font-semibold text-ink"
                        value={e2eeRecoveryKeyShown}
                        copyLabel={$localizedText.cloud.mcp.copy}
                        copiedLabel={$localizedText.cloud.mcp.copied}
                        copied={mcpCopied === 'e2ee-rk'}
                        on:copy={() => copyMcp(e2eeRecoveryKeyShown, 'e2ee-rk')}
                      />
                    {/if}
                    {#if e2eeRotateOpen}
                      <form class="flex flex-wrap items-end gap-2 border-t border-[var(--monos-hairline)] pt-2" on:submit|preventDefault={handleRotateE2eePassphrase}>
                        <div class="min-w-48 flex-1">
                          <PasswordField id="cloud-e2ee-new-pass" variant="boxed" size="sm" label={$locale === 'ru' ? 'Новая мастер-фраза' : 'New master passphrase'} showLabel={$localizedText.cloud.showPassword} bind:value={e2eeNewPassphrase} autocomplete="new-password" />
                        </div>
                        <Button variant="primary" size="sm" type="submit" disabled={e2eeBusy || !e2eeNewPassphrase} loading={e2eeBusyAction === 'rotate'}>
                          {$locale === 'ru' ? 'Сменить фразу' : 'Change passphrase'}
                        </Button>
                      </form>
                    {/if}
                    {#if e2eeRenewOpen}
                      <form class="flex flex-wrap items-end gap-2 border-t border-[var(--monos-hairline)] pt-2" on:submit|preventDefault={handleCreateE2eeRecovery}>
                        <div class="min-w-48 flex-1">
                          <PasswordField id="cloud-e2ee-renew-pass" variant="boxed" size="sm" label={$locale === 'ru' ? 'Текущая мастер-фраза' : 'Current master passphrase'} showLabel={$localizedText.cloud.showPassword} bind:value={e2eeRenewPassphrase} autocomplete="off" />
                        </div>
                        <Button variant="primary" size="sm" type="submit" disabled={e2eeBusy || !e2eeRenewPassphrase} loading={e2eeBusyAction === 'keyring'}>
                          {$locale === 'ru' ? 'Выпустить новый ключ' : 'Create new key'}
                        </Button>
                      </form>
                    {/if}
                  {:else}
                    <form class="flex flex-wrap items-end justify-end gap-2" on:submit|preventDefault={handleUnlockE2ee}>
                      <div class="min-w-56 flex-1">
                        <PasswordField
                          id="cloud-e2ee-passphrase"
                          variant="boxed"
                          size="sm"
                          label={$locale === 'ru' ? 'Мастер-пароль E2EE' : 'E2EE master passphrase'}
                          showLabel={$localizedText.cloud.showPassword}
                          bind:value={e2eePassphrase}
                          disabled={e2eeBusy}
                          autocomplete="off"
                        />
                      </div>
                      {#if !e2eeKeyring}
                        <div class="min-w-56 flex-1">
                          <PasswordField
                            id="cloud-e2ee-passphrase-repeat"
                            variant="boxed"
                            size="sm"
                            label={$localizedText.lock.repeatPassphrase}
                            showLabel={$localizedText.cloud.showPassword}
                            bind:value={e2eePassphraseRepeat}
                            disabled={e2eeBusy}
                            autocomplete="new-password"
                          />
                        </div>
                      {/if}
                      <Button variant="primary" size="sm" class="shrink-0 normal-case tracking-normal font-medium" type="submit" disabled={e2eeBusy || !e2eePassphrase || (!e2eeKeyring && !e2eePassphraseRepeat)} loading={e2eeBusyAction === 'unlock'}>
                        {e2eeKeyring ? ($locale === 'ru' ? 'Разблокировать ключ' : 'Unlock master key') : ($locale === 'ru' ? 'Включить шифрование' : 'Enable encryption')}
                      </Button>
                    </form>
                    <div class="flex justify-end">
                      <Button variant="text" size="sm" class="text-xs normal-case tracking-normal" on:click={() => { e2eeRecoverOpen = !e2eeRecoverOpen; void loadE2eeKeyring(); }}>
                        {$locale === 'ru' ? 'Восстановить по ключу' : 'Recover with recovery key'}
                      </Button>
                    </div>
                    {#if e2eeRecoverOpen}
                      <form class="space-y-2 border-t border-[var(--monos-hairline)] pt-2" on:submit|preventDefault={handleRecoverE2eeKey}>
                        <div class="grid gap-2 sm:grid-cols-2">
                          <TextField id="cloud-e2ee-rk-input" variant="boxed" size="sm" label={$locale === 'ru' ? 'Ключ восстановления' : 'Recovery key'} bind:value={e2eeRecoveryInput} />
                          <PasswordField id="cloud-e2ee-rk-new-pass" variant="boxed" size="sm" label={$locale === 'ru' ? 'Новая мастер-фраза' : 'New passphrase'} showLabel={$localizedText.cloud.showPassword} bind:value={e2eeNewPassphrase} autocomplete="new-password" />
                        </div>
                        <div class="flex justify-end">
                          <Button variant="secondary" size="sm" type="submit" disabled={e2eeBusy || !e2eeKeyring || !e2eeRecoveryInput.trim() || !e2eeNewPassphrase} loading={e2eeBusyAction === 'recover'}>
                            {$locale === 'ru' ? 'Восстановить доступ' : 'Recover key'}
                          </Button>
                        </div>
                      </form>
                    {/if}
                  {/if}
                  {#if e2eeProgress}<p class="text-xs tabular-nums text-ink-soft">{e2eeProgress}</p>{/if}
                  {#if e2eeStatus}<p class="text-xs text-ink-soft">{e2eeStatus}</p>{/if}
                  {#if e2eeError}<Notice tone="danger">{e2eeError}</Notice>{/if}
                </div>
            </SettingsDisclosure>

            {#if confirmingE2eeAction === 'encrypt'}
              <ConfirmModal
                title={$locale === 'ru' ? 'Зашифровать все заметки?' : 'Encrypt all notes?'}
                message={$locale === 'ru' ? 'Все незашифрованные заметки будут зашифрованы текущим мастер-ключом. Без пароля прочитать их невозможно' : 'Every unlocked note will be encrypted with your current master key. Without the passphrase they cannot be read'}
                confirmLabel={$locale === 'ru' ? 'Зашифровать' : 'Encrypt all'}
                on:confirm={batchEncryptAllE2ee}
                on:cancel={() => { confirmingE2eeAction = ''; }}
              />
            {:else if confirmingE2eeAction === 'decrypt'}
              <ConfirmModal
                danger={true}
                title={$locale === 'ru' ? 'Расшифровать все заметки?' : 'Decrypt all notes?'}
                message={$locale === 'ru' ? 'Все E2EE-заметки будут сохранены в обычном виде на сервере' : 'Every E2EE note will be restored to plaintext on the server'}
                confirmLabel={$locale === 'ru' ? 'Расшифровать' : 'Decrypt all'}
                on:confirm={batchDecryptAllE2ee}
                on:cancel={() => { confirmingE2eeAction = ''; }}
              />
            {/if}

            {#if desktopBridge}
              <div class="space-y-3 border-t border-[var(--monos-hairline)] pt-4" data-testid="cloud-desktop-section">
                <div class="space-y-1">
                  <h3 class="text-xs font-semibold text-ink">{$localizedText.cloud.desktop.title}</h3>
                  <p class="text-xs text-ink-soft">{$localizedText.cloud.desktop.hint}</p>
                </div>
                <form class="flex flex-wrap items-end justify-end gap-2" on:submit|preventDefault={connectDesktopCloud}>
                  <div class="min-w-56 flex-1">
                    <TextField
                      id="cloud-desktop-server-url"
                      type="url"
                      variant="boxed"
                      size="sm"
                      label={$localizedText.cloud.desktop.serverLabel}
                      placeholder={$localizedText.cloud.desktop.serverPlaceholder}
                      bind:value={desktopCloudUrl}
                      disabled={desktopBusy}
                    />
                  </div>
                  <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" type="submit" disabled={desktopBusy} loading={desktopBusy}>
                    {$localizedText.cloud.desktop.connect}
                  </Button>
                </form>
                {#if desktopError}
                  <Notice tone="danger">{desktopError}</Notice>
                {/if}
              </div>
            {/if}
          </Card>
        </section>

        {#if androidBridge}
          <section id="cloud-settings-app" class="scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] lg:scroll-mt-6" data-testid="cloud-settings-app">
            <Card padding="lg" class="space-y-4 !border-[var(--monos-card-border)] !bg-[var(--monos-card-bg)] [box-shadow:var(--monos-card-shadow)]">
              <h2 class="text-sm font-semibold text-ink">{$localizedText.cloud.settings.sections.app}</h2>
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="min-w-0 space-y-1">
                  {#if androidVersion}
                    <p class="text-sm text-ink" data-testid="cloud-app-version">{$localizedText.cloud.androidApp.version(androidVersion)}</p>
                  {/if}
                  <p class="text-xs text-ink-soft" role="status" data-testid="cloud-app-update-status">{androidUpdateStatus}</p>
                </div>
                {#if androidUpdateUrl}
                  <Button variant="primary" size="sm" class="monos-cta normal-case tracking-normal font-semibold" on:click={() => androidBridge?.downloadUpdate?.(androidUpdateUrl)}>
                    {$localizedText.cloud.androidApp.update}
                  </Button>
                {:else}
                  <Button variant="secondary" size="sm" class="normal-case tracking-normal font-medium" on:click={triggerAndroidUpdateCheck}>
                    {$localizedText.cloud.androidApp.check}
                  </Button>
                {/if}
              </div>
              {#if androidBioAvailable}
                <Checkbox id="cloud-android-biometric" checked={androidBioEnabled} on:change={(e) => toggleAndroidBiometric(e.target.checked)}>
                  {$locale === 'ru' ? 'Запрашивать биометрию при входе' : 'Require biometrics to unlock'}
                </Checkbox>
              {/if}
            </Card>
          </section>
        {/if}

        {#if siteVersion}
          <p class="text-center text-xs text-ink-soft" data-testid="cloud-site-version">{$localizedText.cloud.settings.version(siteVersion)}</p>
        {/if}
      </div>
    </div>
  </div>
</div>
