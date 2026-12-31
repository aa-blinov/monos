<script>
  import { scrollBehavior } from '../lib/motion.js';
  import { ShieldAlert } from 'lucide-svelte';
  import { announceNotesPulled } from '../lib/note-refresh.js';
  import { get } from 'svelte/store';
  import { preferenceSnapshot } from '../lib/stores/persisted.js';
  import { detectPlatform } from '../lib/shortcut-label.js';
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { Button, Card, Checkbox, FieldControl, SegmentedControl } from '@monos/ui';
  import ConflictResolver from './ConflictResolver.svelte';
  import ConflictCopyMergeModal from './ConflictCopyMergeModal.svelte';
  import AgentSettings from './AgentSettings.svelte';
  import { terminalBridge } from '../lib/terminal.js';
  import ConfirmModal from './ConfirmModal.svelte';
  import { DEFAULT_SYNC_MINUTES, gitFailureText, normalizeSyncMinutes, setAutoSyncPolicy, uploadsChanges } from '../lib/git-sync.js';
  import { themes, resolveThemeName } from '../lib/themes.js';
  import { fontOptions, fontSizeOptions, editorFontSizeOptions, lineHeightOptions, contentWidthOptions, currentFontName } from '../lib/fonts.js';
  import { isSupportedLocale, locale, localeOptions, localizedText, uiText } from '../lib/strings.js';
  import { activeTheme, themeMode, fontFamily, fontSize, editorFontSize, editorState, settingsSection, tabsToSpaces, lineHeight, contentWidth } from '../stores.js';
  import { noteMode } from '../lib/note-mode.js';
  import ConnectStatus from './ConnectStatus.svelte';
  import SettingsNav from './SettingsNav.svelte';
  import { applyWritingPreset as applyWritingPresetToStores } from '../lib/writing-preset.js';
  import { exportNotesArchive, importNotesArchive } from '../lib/backup.js';
    import { printTreeToPdf } from '../lib/print.js';
  import { fetchClipperToken } from '../lib/clipper.js';
  import {
    chooseNotesFolderRequest,
    deleteFileRequest,
    forgetNotesFolderRequest,
    loadBrokenLinksRequest,
    loadLanAccessRequest,
    loadMaintenanceRequest,
    loadMcpRequest,
    loadStorageRequest,
    publishSiteRequest,
    regenerateLanTokenRequest,
    regenerateMcpTokenRequest,
    setLanAccessRequest,
    setMcpEnabledRequest,
  } from '../lib/editor-api.js';
  import { interfaceDateTime, isoDate } from '../lib/date-format.js';
  import { pathTail, shortenHomePath } from '../lib/folder-path.js';
  import appPackage from '../../../../package.json';
  import { qrPath } from '../lib/qr-code.js';
  import { relativeDay } from '../lib/date-format.js';
  import { conflictNotePath, refreshConflicts, revealConflicts } from '../lib/git-conflicts.js';

  const dispatch = createEventDispatcher();

  // Signing out of GitHub removes the saved token, so it asks first, as other removals do.
  let confirmingGitReset = false;

  function resetGitAuth() {
    confirmingGitReset = false;
    isAuthenticated = false;
    gitTokenStored = false;
    tokenFromStore = false;
    settings.git_token = '';
    settings.git_owner = DEFAULT_GIT_OWNER;
    settings.git_repo = '';
    gitRepos = [];
    gitBranches = [];
    // An empty token in a later save would be ignored by the server (it is what the form holds before the token is
    // revealed), so signing out says "clear it" explicitly.
    void fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ git_token: null, git_owner: DEFAULT_GIT_OWNER, git_repo: '' }) }).catch((e) => console.error(e));
  }
  // Filled from the token's GitHub login after Authorize; an invented owner would point at someone else's account.
  const DEFAULT_GIT_OWNER = '';
  const appVersion = appPackage.version;
  // Reactive, so the labels follow the interface language without a reload.
  $: themeModeOptions = [
    { value: 'system', label: () => $localizedText.settings.themeModeSystem },
    { value: 'light', label: () => $localizedText.settings.themeModeLight },
    { value: 'dark', label: () => $localizedText.settings.themeModeDark },
  ];
  $: themeModeChoices = themeModeOptions.map((option) => ({ value: option.value, label: option.label() }));

  $: localizedFontSizeOptions = fontSizeOptions.map(option => ({
    ...option,
    label: $localizedText.optionLabels.fontSize[option.value] || option.name,
  }));
  $: localeSelectOptions = localeOptions.map((option) => ({ value: option.value, label: option.label }));
  $: fontSelectOptions = fontOptions.map((font) => ({
    value: font.name,
    label: font.category === 'system' ? $localizedText.settings.fontSystem : `${font.name} (${$localizedText.optionLabels.fontCategory?.[font.category] || font.category})`,
  }));
  $: fontSizeSelectOptions = localizedFontSizeOptions.map((option) => ({ value: option.value, label: `${option.label} (${option.base})` }));
  $: editorFontSizeSelectOptions = localizedEditorFontSizeOptions.map((option) => ({ value: option.value, label: `${option.label} (${option.base})` }));
  $: tabsSelectOptions = [
    { value: 'off', label: $localizedText.settings.tabsOff },
    { value: '2', label: $localizedText.settings.tabs2 },
    { value: '4', label: $localizedText.settings.tabs4 },
  ];
  $: contentWidthSelectOptions = localizedContentWidthOptions.map((option) => ({ value: option.value, label: option.label }));
  $: lineHeightSelectOptions = localizedLineHeightOptions.map((option) => ({ value: option.value, label: option.label }));
  $: noteModeSelectOptions = [
    { value: 'rich', label: $localizedText.settings.noteModeRich },
    { value: 'split', label: $locale === 'ru' ? 'Разделить (Markdown + превью)' : 'Split (Markdown + Preview)' },
    { value: 'source', label: $localizedText.settings.noteModeSource },
  ];
  $: gitRepoSelectOptions = [
    { value: '', label: $localizedText.settings.select },
    ...gitRepos.map((repo) => ({ value: getRepoOptionValue(repo), label: getRepoOptionLabel(repo) })),
  ];
  $: gitBranchSelectOptions = isLoadingBranches
    ? [{ value: '', label: $localizedText.settings.loading, disabled: true }]
    : gitBranches.length
      ? gitBranches.map((branch) => ({ value: branch, label: branch }))
      : [{ value: 'master', label: 'master' }];
  $: localizedEditorFontSizeOptions = editorFontSizeOptions.map(option => ({
    ...option,
    label: $localizedText.optionLabels.fontSize[option.value] || option.name,
  }));
  $: localizedContentWidthOptions = contentWidthOptions.map(option => ({
    ...option,
    label: $localizedText.optionLabels.contentWidth[option.value] || option.name,
  }));
  $: localizedLineHeightOptions = lineHeightOptions.map(option => ({
    ...option,
    label: $localizedText.optionLabels.lineHeight[option.value] || option.name,
  }));

  let settings = {
    git_auto_sync_minutes: DEFAULT_SYNC_MINUTES,
    git_auto_upload: false,
    git_auto_upload_quit: false,
    git_commit_message: uiText.settings.defaultCommitMessage,
    git_token: '',
    git_owner: DEFAULT_GIT_OWNER,
    git_repo: '',
    git_branch: 'master',
    device_name: '',
    locale: 'en',
  };

  let gitStatus = null;
  // Showing a folder is the shell's work: the web build has no Finder, and a button that cannot work is a lie.
  const settingsCanReveal = typeof window !== 'undefined' && Boolean(window.monosMenu?.reveal);
  let gitRepos = [];
  // Making the repository from here: the setup asks for one the person may not have, and sending them to GitHub
  // for five steps is where the sync stopped being worth it.
  let newRepoName = 'monos-notes';
  let creatingRepo = false;
  let createRepoError = '';
  let createRepoMessage = '';
  let gitBranches = [];
  let gitConflicts = [];
  let conflictDetails = [];
  let showConflictResolver = false;
  let conflictBusy = false;
  $: fileConflictDetails = conflictDetails.filter((item) => !String(item.path).endsWith('.md'));
  let conflictIndex = 0;
  let isLoadingRepos = false;
  let isLoadingBranches = false;
  let isConnecting = false;
  // The connection to GitHub, as ConnectStatus shows it beside the button.
  let connectPhase = 'idle';
  let connectMessage = '';
  let connectSeconds = 0;
  let connectTicker = null;
  let connectedTarget = { repo: '', branch: '' };
  let isSettingUp = false;
  let isAuthenticated = false;
  // The settings say only that a token is stored: reading it wakes the macOS keychain, which can stop the whole app
  // behind a password dialog. The text is fetched where it is used (`ensureGitToken`), and a token fetched that way
  // is never sent back in a save.
  let gitTokenStored = false;
  let tokenFromStore = false;
  let isSyncing = false;
  // What the Sync button will send: a number, so pressing it is a decision and not a hope.
  $: unsentCount = Array.isArray(gitStatus?.unsent) ? gitStatus.unsent.length : 0;
  let isCheckingStatus = false;
  let isExporting = false;
  let isImporting = false;
  let backupStatus = '';
  let backupError = '';
  let selectedArchiveName = '';
  let printStatus = '';
  let printError = '';
  let clipperToken = '';
  let clipperError = '';
  let showClipperToken = false;
  let repoSafety = null;
  let scopeWarnings = [];
  let connectionStatus = 'loading';
  let connectionReport = {
    broken: [],
    orphans: [],
    orphanCount: 0,
    stale: [],
    staleCount: 0,
    staleDays: 180,
    conflictCopies: [],
    conflictCopyCount: 0,
  };
  // A sync conflict copy waiting for the person's decision. Moving it to the trash waits for a confirmation.
  let copyToTrash = null;
  let copyToMerge = null;
  let copyError = '';
  let copyMergeNotice = '';
  let publishFolder = '';
  let publishBusy = false;
  let publishStatus = '';
  let publishError = '';
  // Access from other devices. A device that got in with a link sees 'remote' here: the server answers
  // this computer's settings only to this computer.
  let lan = { enabled: false, token: null, urls: [], restartRequired: false };
  // Remount nonce for the toggles below: the kit Checkbox binds its own checked internally, so a
  // failed save that leaves the prop unchanged never writes it back — the box keeps showing the
  // state the server refused. Bumping the nonce after a failure remounts it from the true value.
  let lanCheckboxNonce = 0;
  let mcpCheckboxNonce = 0;
  // The nonce remount destroys the focused toggle input: after a failed save the focus would land on
  // the page body. Put it back on the remounted toggle — but only when focus was actually lost, so a
  // failed token renewal (focus on its button) does not have its focus stolen by the toggle.
  function restoreToggleFocus(id) {
    tick().then(() => {
      const active = document.activeElement;
      if (!active || active === document.body || !document.contains(active)) {
        document.getElementById(id)?.focus();
      }
    });
  }
  let lanStatus = 'loading';
  let lanBusy = false;
  let lanError = '';
  let lanNotice = '';
  let confirmingLanRenew = false;
  // MCP has its own token: the LAN link opens the web app, while this one exposes note tools to an AI client.
  let mcp = { enabled: false, url: '', token: '', stdioCommand: 'Monos --mcp-stdio' };
  let mcpStatus = 'loading';
  let mcpBusy = false;
  let mcpError = '';
  let mcpNotice = '';
  let mcpCopied = '';
  let mcpCopyTimer;
  let confirmingMcpRenew = false;
  const localDesktopBridge = typeof window !== 'undefined' && window.monosDesktop?.mode === 'local'
    ? window.monosDesktop
    : null;
  let desktopCloudUrl = 'https://monos.blinov.monster';
  let desktopCloudUrlDirty = false;
  let desktopCloudBusy = false;
  let desktopCloudError = '';

  async function switchLocalDesktopToCloud() {
    if (!localDesktopBridge || desktopCloudBusy) return;
    desktopCloudBusy = true;
    desktopCloudError = '';
    try {
      const res = await localDesktopBridge.switchToCloud(desktopCloudUrl);
      if (res && res.ok === false) desktopCloudError = $localizedText.cloud.desktop.invalidUrl;
    } catch {
      desktopCloudError = $localizedText.cloud.desktop.invalidUrl;
    } finally {
      desktopCloudBusy = false;
    }
  }
  // The address the QR code shows: the one picked, or the first one.
  let qrUrl = '';
  $: shownQrUrl = lan.urls.includes(qrUrl) ? qrUrl : (lan.urls[0] || '');
  $: shownQr = shownQrUrl ? qrPath(shownQrUrl) : null;

  onMount(async () => {
    loadLanAccess();
    loadMcp();
    loadStorage();
    if (localDesktopBridge) {
      try {
        const cfg = await localDesktopBridge.getConfig();
        if (!desktopCloudUrlDirty && (cfg?.cloudUrl || cfg?.defaultCloudUrl)) desktopCloudUrl = cfg.cloudUrl || cfg.defaultCloudUrl;
      } catch {
        // keep default URL
      }
    }
  });

  // The two reports under "Advanced" read every note on disk; they run when that section is first opened,
  // not each time Settings is (on a big vault they were most of what Settings waited for).
  let advancedLoaded = false;
  function loadAdvancedReports(event) {
    if (advancedLoaded || !event.currentTarget.open) return;
    advancedLoaded = true;
    loadConnectionReport();
  }

  // Where the notes live. A chosen folder opens on the next start; the section says so until then.
  let storage = null;
  let storageStatus = 'loading';
  let storageBusy = false;
  let storageError = '';

  async function loadStorage() {
    try {
      storage = await loadStorageRequest();
      storageStatus = 'ready';
    } catch (error) {
      storageStatus = error?.status === 403 ? 'remote' : 'error';
    }
  }

  // A canceled folder dialog changes nothing; the notes themselves are never moved.
  async function chooseStorage() {
    storageBusy = true;
    storageError = '';
    try {
      const result = await chooseNotesFolderRequest();
      if (!result.canceled) storage = result;
    } catch (error) {
      console.error('Failed to choose the notes folder:', error);
      storageError = storageErrorText(error);
    } finally {
      storageBusy = false;
    }
  }

  async function useDefaultStorage() {
    storageBusy = true;
    storageError = '';
    try {
      storage = await forgetNotesFolderRequest();
    } catch (error) {
      console.error('Failed to go back to the default notes folder:', error);
      storageError = $localizedText.settings.storageFailed;
    } finally {
      storageBusy = false;
    }
  }

  function storageErrorText(error) {
    if (error?.status === 409) return $localizedText.settings.storageInAppOnly;
    if (error?.status === 400) return $localizedText.settings.storageInvalid;
    return $localizedText.settings.storageFailed;
  }

  async function loadLanAccess() {
    try {
      lan = await loadLanAccessRequest();
      lanStatus = 'ready';
    } catch (error) {
      lanStatus = error?.status === 403 ? 'remote' : 'error';
    }
  }

  // The switch and the token change at once; a new address takes effect after a restart.
  async function changeLanAccess(change) {
    lanBusy = true;
    lanError = '';
    lanNotice = '';
    try {
      lan = await change();
    } catch (error) {
      console.error('Failed to change access from other devices:', error);
      lanError = $localizedText.settings.lanFailed;
      lan = { ...lan };
      lanCheckboxNonce += 1;
      restoreToggleFocus('lan-enabled');
    } finally {
      lanBusy = false;
    }
  }

  // The folder is the one thing a person can check outside the app: a path they can copy is a path they can paste
  // into Finder, a backup script or a question to support, instead of retyping it from a screenshot.
  let storageCopied = false;
  let storageCopyTimer;
  async function copyStoragePath() {
    if (!storage?.folder) return;
    try {
      await navigator.clipboard.writeText(storage.folder);
      storageCopied = true;
      clearTimeout(storageCopyTimer);
      storageCopyTimer = setTimeout(() => { storageCopied = false; }, 2000);
    } catch {
      storageCopied = false;
    }
  }

  async function copyLanUrl(url) {
    lanError = '';
    try {
      await navigator.clipboard.writeText(url);
      lanNotice = $localizedText.settings.lanCopied;
    } catch {
      lanNotice = '';
      lanError = $localizedText.settings.lanCopyFailed;
    }
  }

  function toggleLanAccess(enabled) {
    return changeLanAccess(() => setLanAccessRequest(enabled));
  }

  function renewLanToken() {
    confirmingLanRenew = false;
    return changeLanAccess(() => regenerateLanTokenRequest());
  }

  async function loadMcp() {
    try {
      mcp = await loadMcpRequest();
      mcpStatus = 'ready';
    } catch (error) {
      mcpStatus = error?.status === 403 ? 'remote' : 'error';
    }
  }

  async function changeMcp(change) {
    mcpBusy = true;
    mcpError = '';
    mcpNotice = '';
    try {
      mcp = await change();
    } catch (error) {
      console.error('Failed to change MCP settings:', error);
      mcpError = $localizedText.settings.mcpFailed;
      mcp = { ...mcp };
      mcpCheckboxNonce += 1;
      restoreToggleFocus('mcp-enabled');
    } finally {
      mcpBusy = false;
    }
  }

  async function copyMcp(value, field) {
    if (!value) return;
    mcpError = '';
    try {
      await navigator.clipboard.writeText(value);
      mcpCopied = field;
      mcpNotice = $localizedText.settings.mcpCopied;
      clearTimeout(mcpCopyTimer);
      mcpCopyTimer = setTimeout(() => { mcpCopied = ''; mcpNotice = ''; }, 2000);
    } catch {
      mcpNotice = '';
      mcpError = $localizedText.settings.mcpCopyFailed;
    }
  }

  function toggleMcp(enabled) {
    return changeMcp(() => setMcpEnabledRequest(enabled));
  }

  function renewMcpToken() {
    confirmingMcpRenew = false;
    return changeMcp(() => regenerateMcpTokenRequest());
  }

  // Broken links, notes no link reaches and notes gone quiet. Read-only: a row opens its note.
  async function loadConnectionReport() {
    connectionStatus = 'loading';
    try {
      const [broken, maintenance] = await Promise.all([loadBrokenLinksRequest(), loadMaintenanceRequest()]);
      connectionReport = { ...connectionReport, ...maintenance, broken: Array.isArray(broken) ? broken : [] };
      connectionStatus = 'ready';
    } catch {
      connectionStatus = 'error';
    }
  }

  async function trashConflictCopy() {
    const copy = copyToTrash;
    copyToTrash = null;
    copyError = '';
    copyMergeNotice = '';
    try {
      await deleteFileRequest(copy.path);
      await loadConnectionReport();
    } catch (error) {
      console.error('Failed to move the conflict copy to the trash:', error);
      copyError = $localizedText.settings.conflictTrashFailed;
    }
  }

  function conflictCopyMerged(event) {
    copyToMerge = null;
    copyError = '';
    const result = event.detail || {};
    copyMergeNotice = result.copyTrashed
      ? $localizedText.settings.conflictMergeApplied
      : $localizedText.settings.conflictMergeCopyKept;
    announceNotesPulled();
    void loadConnectionReport();
  }

  // Writes the notes as a static site into `<folder>/monos-site`. The folder is typed by the person.
  async function publishNotes() {
    publishBusy = true;
    publishStatus = '';
    publishError = '';
    try {
      const result = await publishSiteRequest(publishFolder.trim());
      publishStatus = $localizedText.settings.publishedTo
        .replace('{pages}', String(result.pages))
        .replace('{path}', result.outputDir);
    } catch (error) {
      console.error('Failed to publish the site:', error);
      publishError = error?.message || $localizedText.settings.publishFailed;
    } finally {
      publishBusy = false;
    }
  }

  function noteNameOf(notePath) {
    return String(notePath || '').split('/').pop().replace(/\.md$/i, '');
  }

  function openNote(notePath) {
    if (!notePath) return;
    dispatch('navigate', { path: notePath, name: noteNameOf(notePath), isDir: false });
  }

  async function printAllNotes() {
    printStatus = '';
    printError = '';
    try {
      await printTreeToPdf('');
      printStatus = $localizedText.settings.printReady;
    } catch (error) {
      printError = $localizedText.settings.backupError(error?.message || String(error));
    }
  }

  async function revealClipperToken() {
    clipperError = '';
    try {
      clipperToken = await fetchClipperToken();
      showClipperToken = true;
    } catch (error) {
      clipperError = $localizedText.settings.clipperError(error?.message || String(error));
    }
  }
  let archiveInput;
  // Six palettes fit one row until the interface text grows: then a name such as "Catppuccin" would be cut, so two rows of three.
  // Six in a row need the width of an `xl` window: between 1024 and 1100 the column of parts leaves the cards too narrow
  // for "Catppuccin" and "Solarized".
  $: themeGridClass = ['large', 'xlarge'].includes($fontSize) ? 'sm:grid-cols-3' : 'sm:grid-cols-3 xl:grid-cols-6';
  let gitError = '';
  // The sentence about where the token is kept names the key store of this system.
  const platform = detectPlatform();

  function getSelectedRepoFullName() {
    if (!settings.git_repo) return '';
    if (settings.git_repo.includes('/')) return settings.git_repo;
    if (settings.git_owner) return `${settings.git_owner}/${settings.git_repo}`;
    return settings.git_repo;
  }

  function normalizeRepoList(payload) {
    return Array.isArray(payload) ? payload : [];
  }

  function normalizeBranchList(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.branches)) return payload.branches;
    return [];
  }

  function normalizeConflictList(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.conflicts)) return payload.conflicts;
    return [];
  }

  function getRepoOptionValue(repo) {
    if (typeof repo === 'string') return repo;
    return repo.full_name || repo.name || '';
  }

  function getRepoOptionLabel(repo) {
    if (typeof repo === 'string') return repo;
    return repo.full_name || repo.name || '';
  }

  function getConflictLabel(conflict) {
    if (typeof conflict === 'string') return conflict;
    return conflict?.path || '';
  }

  async function loadSettings() {
    try {
      const r = await fetch('/api/settings');
      if (r.ok) {
        const saved = await r.json();
        settings = { ...settings, ...saved };
        gitTokenStored = saved.git_token_set === true;
        delete settings.git_token_set;
        const resolvedTheme = resolveThemeName(saved.theme);
        if (resolvedTheme) $activeTheme = resolvedTheme;
        if (['system', 'light', 'dark'].includes(saved.themeMode)) $themeMode = saved.themeMode;
        if (saved.fontFamily) $fontFamily = currentFontName(saved.fontFamily);
        if (saved.fontSize) $fontSize = saved.fontSize;
        if (isSupportedLocale(saved.locale)) $locale = saved.locale;
      }
    } catch (e) { console.error(e); }

    // No name chosen yet: the computer's own is filled in, to keep or change while connecting GitHub.
    if (!String(settings.device_name || '').trim()) {
      try {
        const response = await fetch('/api/device');
        if (response.ok) {
          const device = await response.json();
          settings.device_name = device.name || device.suggested || '';
        }
      } catch { /* the placeholder stays */ }
    }

    // The lists need the token, so they wait until the sync part is in view (`gitListsWanted`).
    if (gitTokenStored) isAuthenticated = true;
  }

  // The token for GitHub calls: the one just typed, or the stored one, fetched the first time it is needed.
  let tokenRequest = null;
  function ensureGitToken() {
    if (settings.git_token) return Promise.resolve(settings.git_token);
    if (!gitTokenStored) return Promise.resolve('');
    tokenRequest ??= (async () => {
      try {
        const response = await fetch('/api/settings/secret?key=git_token');
        if (response.ok) {
          const value = String((await response.json()).value || '');
          if (value && !settings.git_token) {
            settings.git_token = value;
            tokenFromStore = true;
          }
        }
      } catch (e) { console.error(e); }
      finally { tokenRequest = null; }
      return settings.git_token;
    })();
    return tokenRequest;
  }

  // The repository and branch lists are loaded once, when the sync part is first in view (at once without
  // IntersectionObserver).
  let gitListsWanted = false;
  let gitListsLoaded = false;
  function seenOnce(node) {
    if (typeof IntersectionObserver === 'undefined') {
      gitListsWanted = true;
      return {};
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      gitListsWanted = true;
      observer.disconnect();
    });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }
  async function loadGitLists() {
    gitListsLoaded = true;
    await fetchRepos();
    if (settings.git_repo) await loadBranches();
  }
  $: if (gitListsWanted && isAuthenticated && gitTokenStored && !gitListsLoaded) void loadGitLists();

  // The automatic sync takes the new choices at once: its timer restarts with the new interval.
  async function saveAutoSync() {
    settings.git_auto_sync_minutes = normalizeSyncMinutes(settings.git_auto_sync_minutes);
    await saveSettings();
    setAutoSyncPolicy({ minutes: settings.git_auto_sync_minutes, upload: settings.git_auto_upload });
  }

  // The name goes through its own route: it also re-signs this device's next commits in git.
  async function saveDeviceName() {
    const name = String(settings.device_name || '').trim();
    if (!name) return;
    try {
      const response = await fetch('/api/device', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
      if (response.ok) settings.device_name = (await response.json()).name;
    } catch (e) { console.error(e); }
  }

  async function saveSettings() {
    try {
      // The form holds the settings as they were when the page opened: the live preferences go over them.
      const payload = { ...settings, ...preferenceSnapshot(), theme: $activeTheme, themeMode: $themeMode, fontFamily: $fontFamily, fontSize: $fontSize, editorFontSize: $editorFontSize, noteMode: $noteMode, locale: $locale };
      if (tokenFromStore || !payload.git_token) delete payload.git_token;
      await fetch('/api/settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (payload.git_token) gitTokenStored = true;
    } catch (e) { console.error(e); }
  }

  async function fetchRepos() {
    const token = await ensureGitToken();
    if (!token) return;
    isLoadingRepos = true;
    try {
      const r = await fetch(`/api/git/repos?token=${encodeURIComponent(token)}`);
      if (r.ok) gitRepos = normalizeRepoList(await r.json());
    } catch (e) { console.error(e); }
    finally { isLoadingRepos = false; }
  }

  async function createRepository() {
    if (creatingRepo) return;
    const token = await ensureGitToken();
    if (!token) { createRepoError = $localizedText.settings.invalidToken; return; }
    creatingRepo = true;
    createRepoError = '';
    createRepoMessage = '';
    try {
      const answer = await fetch('/api/git/create-repo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, name: newRepoName }),
      });
      const data = await answer.json().catch(() => ({}));
      if (!answer.ok) {
        createRepoError = gitFailureText(data, $localizedText.settings, $localizedText.settings.createRepoFailed, { useDetail: true });
        return;
      }
      const fullName = String(data.full_name || '');
      settings.git_owner = fullName.split('/')[0] || settings.git_owner;
      await fetchRepos();
      const option = gitRepos.find((repo) => getRepoOptionValue(repo) === fullName);
      if (option) {
        settings.git_repo = getRepoOptionValue(option);
        await saveSettings();
        await loadBranches();
        await checkRepoSafety();
      }
      createRepoMessage = $localizedText.settings.createRepoDone(fullName);
    } catch (error) {
      createRepoError = error?.message || $localizedText.settings.createRepoFailed;
    } finally {
      creatingRepo = false;
    }
  }

  // A key is checked by itself: two buttons, one after the other, left the person guessing which one to press.
  let tokenCheckTimer = null;
  // Signing in without a key: available only when this build has its own GitHub app.
  let deviceAvailable = false;
  let deviceFlow = null;      // { deviceCode, userCode, verificationUri, interval }
  let deviceBusy = false;
  let deviceError = '';
  let deviceTimer = null;

  function scheduleTokenCheck() {
    if (isAuthenticated) return;
    if (tokenCheckTimer) clearTimeout(tokenCheckTimer);
    tokenCheckTimer = setTimeout(() => { void checkTypedToken(); }, 700);
  }

  async function checkTypedToken() {
    if (isAuthenticated || isConnecting) return;
    // A short string is someone still typing; a key is long, and a paste arrives whole.
    if (settings.git_token.trim().length < 8) return;
    await authenticate();
  }

  async function loadDeviceAvailability() {
    try {
      const answer = await fetch('/api/git/device-available');
      const data = await answer.json().catch(() => ({}));
      deviceAvailable = data?.configured === true;
    } catch {
      deviceAvailable = false;
    }
  }

  async function startDeviceFlow() {
    if (deviceBusy) return;
    deviceBusy = true;
    deviceError = '';
    try {
      const answer = await fetch('/api/git/device-code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await answer.json().catch(() => ({}));
      if (!answer.ok) {
        deviceError = $localizedText.settings.deviceFailed;
        deviceBusy = false;
        return;
      }
      deviceFlow = {
        deviceCode: data.device_code,
        userCode: data.user_code,
        verificationUri: data.verification_uri,
        interval: Number(data.interval) || 5,
      };
      // The browser is where the person finishes; the app only waits.
      window.open(data.verification_uri || 'https://github.com/login/device', '_blank', 'noopener');
      void pollDeviceToken(Number(data.interval) || 5);
    } catch {
      deviceError = $localizedText.settings.deviceFailed;
      deviceBusy = false;
    }
  }

  async function pollDeviceToken(interval) {
    if (!deviceFlow) return;
    deviceTimer = setTimeout(async () => {
      if (!deviceFlow) return;
      try {
        const answer = await fetch('/api/git/device-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device_code: deviceFlow.deviceCode }),
        });
        const data = await answer.json().catch(() => ({}));
        if (data.status === 'authorized' && data.token) {
          settings.git_token = data.token;
          deviceFlow = null;
          deviceBusy = false;
          await authenticate();
          return;
        }
        if (data.status === 'pending') return pollDeviceToken(interval);
        if (data.status === 'slow_down') return pollDeviceToken(Number(data.interval) || interval + 5);
        deviceFlow = null;
        deviceBusy = false;
        deviceError = data.status === 'expired' ? $localizedText.settings.deviceExpired : (data.message || $localizedText.settings.deviceFailed);
      } catch {
        deviceFlow = null;
        deviceBusy = false;
        deviceError = $localizedText.settings.deviceFailed;
      }
    }, Math.max(5, interval) * 1000);
  }

  function cancelDeviceFlow() {
    if (deviceTimer) clearTimeout(deviceTimer);
    deviceTimer = null;
    deviceFlow = null;
    deviceBusy = false;
  }

  function openTokenPage() {
    // Made with the classic recipe: a fine-grained key needs a page of choices, and this one is a single button
    // with the scope the app needs already in the address.
    window.open('https://github.com/settings/tokens/new?description=Monos%20notes&scopes=repo', '_blank', 'noopener');
  }

  async function authenticate() {
    if (!settings.git_token.trim()) return;
    isConnecting = true; gitError = '';
    try {
      const userR = await fetch(`/api/git/user?token=${encodeURIComponent(settings.git_token)}`);
      if (!userR.ok) {
        gitError = gitFailureText(await userR.json().catch(() => ({})), $localizedText.settings, $localizedText.settings.invalidToken, { useDetail: false });
        return;
      }
      settings.git_owner = (await userR.json()).login;
      const reposR = await fetch(`/api/git/repos?token=${encodeURIComponent(settings.git_token)}`);
      if (!reposR.ok) {
        gitError = gitFailureText(await reposR.json().catch(() => ({})), $localizedText.settings, $localizedText.settings.failedToFetchRepos, { useDetail: false });
        return;
      }
      gitRepos = normalizeRepoList(await reposR.json());
      isAuthenticated = true;
      gitListsLoaded = true;
      if (gitRepos.length === 1) settings.git_repo = getRepoOptionValue(gitRepos[0]);
      await saveSettings();
      if (settings.git_repo) { await loadBranches(); await checkRepoSafety(); }
    } catch (e) { gitError = e.message; }
    finally { isConnecting = false; }
  }

  async function onRepoChange() {
    if (connectPhase !== 'connecting') connectPhase = 'idle';
    const repoFullName = getSelectedRepoFullName();
    if (repoFullName.includes('/')) settings.git_owner = repoFullName.split('/')[0];
    await saveSettings();
    if (settings.git_repo) {
      await loadBranches();
      await checkRepoSafety();
    }
  }

  /**
   * Ask GitHub what this repository and this token actually allow, before
   * anything is pushed. A public repo makes the whole vault public text, and
   * history keeps it public after a note is deleted — that is a one-way door
   * worth one extra request.
   */
  async function checkRepoSafety() {
    repoSafety = null;
    scopeWarnings = [];
    const repo = getSelectedRepoFullName();
    const token = await ensureGitToken();
    if (!repo.includes('/') || !token) return;
    try {
      const res = await fetch(`/api/git/repo-check?token=${encodeURIComponent(token)}&repo=${encodeURIComponent(repo)}`);
      if (!res.ok) return;
      repoSafety = await res.json();
      scopeWarnings = repoSafety.scopeWarnings || [];
    } catch {
      repoSafety = null;
    }
  }

  async function loadBranches() {
    const repoFullName = getSelectedRepoFullName();
    const token = await ensureGitToken();
    if (!token || !repoFullName) return;
    isLoadingBranches = true;
    try {
      const r = await fetch(`/api/git/branches?token=${encodeURIComponent(token)}&repo=${encodeURIComponent(repoFullName)}`);
      if (r.ok) {
        gitBranches = normalizeBranchList(await r.json());
        if (gitBranches.length && !gitBranches.includes(settings.git_branch))
          settings.git_branch = gitBranches[0];
      }
    } catch (e) { console.error(e); }
    finally { isLoadingBranches = false; }
  }

  async function setupGitRepo() {
    const repoFullName = getSelectedRepoFullName();
    const token = await ensureGitToken();
    if (!token || !repoFullName) return;
    isSettingUp = true;
    gitError = '';
    connectPhase = 'connecting';
    connectMessage = '';
    connectSeconds = 0;
    connectedTarget = { repo: repoFullName, branch: settings.git_branch };
    clearInterval(connectTicker);
    connectTicker = setInterval(() => { connectSeconds += 1; }, 1000);
    try {
      await saveSettings();
      const r = await fetch('/api/git/setup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, owner: settings.git_owner, repo: repoFullName, branch: settings.git_branch, device_name: settings.device_name })
      });
      const answer = await r.json().catch(() => ({}));
      if (!r.ok) {
        // The reason is shown where the button is, not only in the box above the form, out of sight.
        connectPhase = 'error';
        // The common causes have a sentence of their own in this language; anything else keeps the server's words.
        connectMessage = gitFailureText(answer, $localizedText.settings, $localizedText.settings.connectFailed);
        return;
      }
      await checkGitStatus();
      connectPhase = answer.conflicts ? 'conflicts' : 'done';
    } catch (e) {
      console.error(e);
      connectPhase = 'error';
      connectMessage = $localizedText.settings.connectFailed;
    } finally {
      clearInterval(connectTicker);
      isSettingUp = false;
    }
  }

  // Writing: a serif face, 34rem of measure (about 65-70 characters), ordinary leading. One press, and the note reads
  // like a page instead of a terminal.
  function applyWritingPreset() {
    applyWritingPresetToStores({ fontFamily, editorFontSize, contentWidth, lineHeight });
    saveSettings();
  }

  async function handleSync() {
    if ($editorState.saving || $editorState.dirty) {
      gitError = $editorState.saving
        ? $localizedText.settings.waitForSaveBeforeSync
        : $localizedText.settings.saveBeforeSync;
      return;
    }
    isSyncing = true;
    try {
      const r = await fetch('/api/git/sync', { method: 'POST' });
      const data = await r.json();
      if (r.ok) {
        await checkGitStatus();
        announceNotesPulled();
      }
      if (data.conflicts === true) await loadConflicts();
    } catch (e) { console.error(e); }
    finally { isSyncing = false; }
  }


  async function exportNotes() {
    isExporting = true;
    backupStatus = '';
    backupError = '';
    try {
      const name = await exportNotesArchive({
        onError: (message) => { backupError = $localizedText.settings.backupError(message); },
      });
      if (name) backupStatus = $localizedText.settings.exportComplete;
    } catch (error) {
      backupError = $localizedText.settings.backupError(error.message);
    } finally {
      isExporting = false;
    }
  }

  async function importArchive(file) {
    if (!file) return;
    isImporting = true;
    backupStatus = '';
    backupError = '';
    try {
      const result = await importNotesArchive(file);
      if (!result.ok) throw new Error(result.detail || $localizedText.settings.importFailed);
      backupStatus = $localizedText.settings.importComplete(result.data);
      dispatch('notesImported', result.data);
    } catch (error) {
      backupError = $localizedText.settings.backupError(error.message);
    } finally {
      isImporting = false;
    }
  }

  async function handleImportChange(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    selectedArchiveName = file?.name || '';
    await importArchive(file);
    input.value = '';
    if (!isImporting) selectedArchiveName = '';
  }

  function openArchivePicker() {
    if (isImporting) return;
    dispatch('archivePickerOpened');
    archiveInput?.click();
  }

  async function checkGitStatus() {
    isCheckingStatus = true;
    try {
      const r = await fetch('/api/git/status');
      if (r.ok) {
        gitStatus = await r.json();
        if (gitStatus?.status === 'conflict') {
          await loadConflicts();
        } else {
          gitConflicts = [];
          conflictDetails = [];
          showConflictResolver = false;
        }
        // The board and the tree mark conflicted notes from the same answer.
        void refreshConflicts();
      }
    } catch (e) { console.error(e); }
    finally { isCheckingStatus = false; }
  }

  async function loadConflicts() {
    try {
      const r = await fetch('/api/git/conflicts');
      if (r.ok) {
        const data = await r.json();
        if (data.length > 0 && data[0].ours !== undefined) {
          conflictDetails = data;
          gitConflicts = data.map(d => d.path);
        } else {
          gitConflicts = normalizeConflictList(data);
          conflictDetails = gitConflicts.map(p => ({ path: p, ours: '', theirs: '' }));
        }
      }
    } catch (e) { console.error(e); }
  }

  async function handleConflictResolve(event) {
    const { path: filePath, choice } = event.detail;
    conflictBusy = true;
    try {
      await fetch('/api/git/conflicts/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolutions: { [filePath]: choice } })
      });
      conflictDetails = conflictDetails.filter(c => c.path !== filePath);
      gitConflicts = gitConflicts.filter(p => p !== filePath);
      const left = conflictDetails.filter((item) => !String(item.path).endsWith('.md')).length;
      if (conflictIndex >= left) conflictIndex = Math.max(0, left - 1);
      void refreshConflicts();
      if (left === 0) {
        showConflictResolver = false;
        await checkGitStatus();
        // Resolved is half done until the other devices have it: send it now when sync uploads on its own.
        if (uploadsChanges() && gitStatus?.status !== 'conflict') await handleSync();
      }
    } catch (e) { console.error(e); } finally {
      conflictBusy = false;
    }
  }

  // Opened from the first-run screen at a section: it is scrolled into view and marked for a moment.
  function revealSection(node, id) {
    if (get(settingsSection) !== id) return;
    settingsSection.set('');
    requestAnimationFrame(() => {
      node.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
      node.classList.add('settings-flash');
      setTimeout(() => node.classList.remove('settings-flash'), 1600);
    });
  }

  // Reached from the sidebar's "conflict in N files" link: the list is what the person came for.
  function revealWhenAsked(node) {
    if (!get(revealConflicts)) return;
    revealConflicts.set(false);
    requestAnimationFrame(() => node.scrollIntoView({ block: 'center', behavior: scrollBehavior() }));
  }

  function openConflictResolver() {
    conflictIndex = 0;
    showConflictResolver = true;
  }

  function initSettingsPage() {
    loadSettings();
    checkGitStatus();
  }

  // The parts of the page, for the navigation: the one in view is marked as the page scrolls.
  let scroller;
  let activeGroup = 'settings-appearance';
  $: navItems = [
    { id: 'settings-appearance', label: $localizedText.settings.appearance },
    { id: 'settings-data', label: $localizedText.settings.navData },
    { id: 'settings-sync', label: $localizedText.settings.navSync },
    { id: 'settings-devices', label: $localizedText.settings.navDevices },
    ...(terminalBridge ? [{ id: 'settings-agent', label: $localizedText.agent.title }] : []),
    { id: 'settings-more', label: $localizedText.settings.advanced },
    { id: 'settings-help', label: $localizedText.settings.helpTitle },
  ];

  // A part chosen in the list stays marked while the page scrolls to it: a short part near the end cannot reach the
  // top, and the scroll would otherwise mark its neighbour.
  let navLockUntil = 0;
  // The part that fills the window is the part named. The old rule marked the last heading that passed 140px from the
  // top, and half a screen of «Данные» was labelled «Внешний вид» in three rounds of a review: the tab said one place
  // while the person looked at another. Area counts, not the line a heading crossed.
  // One pass per frame: updateActive measures every section, and scroll fires far more often than frames.
  let activeRaf = 0;
  function scheduleUpdateActive() {
    if (activeRaf) return;
    activeRaf = requestAnimationFrame(() => { activeRaf = 0; updateActive(); });
  }
  function updateActive() {
    if (!scroller || Date.now() < navLockUntil) return;
    const box = scroller.getBoundingClientRect();
    let current = navItems[0]?.id || '';
    let bestArea = 0;
    for (const item of navItems) {
      const element = document.getElementById(item.id);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      const visible = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);
      if (visible > bestArea) {
        bestArea = visible;
        current = item.id;
      }
    }
    activeGroup = current;
  }

  function goToGroupId(id) {
    const element = document.getElementById(id);
    if (!element) return;
    if (element.tagName === 'DETAILS') element.open = true;
    navLockUntil = Date.now() + 1000;
    element.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    activeGroup = id;
  }

  function goToGroup(event) {
    goToGroupId(event.detail);
  }

  onMount(() => {
    initSettingsPage();
    void loadDeviceAvailability();
  });
  onDestroy(() => {
    cancelAnimationFrame(activeRaf);
    clearInterval(connectTicker);
    if (deviceTimer) clearTimeout(deviceTimer);
    if (mcpCopyTimer) clearTimeout(mcpCopyTimer);
    if (tokenCheckTimer) clearTimeout(tokenCheckTimer);
    if (storageCopyTimer) clearTimeout(storageCopyTimer);
  });
</script>

<div class="h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8" bind:this={scroller} on:scroll={scheduleUpdateActive}>
  <div class="mx-auto w-full max-w-6xl">

    <div class="mb-6">
      <h1 class="truncate font-serif text-3xl tracking-tight">{$localizedText.settings.title}</h1>
      <p class="mt-2 max-w-xl text-sm leading-relaxed text-[var(--text-secondary)]">
        {$localizedText.settings.hint}
      </p>
    </div>

    <div class="lg:grid lg:grid-cols-[9.5rem_minmax(0,1fr)] lg:gap-8">
    <SettingsNav items={navItems} active={activeGroup} on:go={goToGroup} />

    <div class="min-w-0 space-y-8">

    <!-- Two questions are asked before any setting: where the files are and whether they have left this computer. Both
         used to sit behind a tab, and a person opening Settings to answer them closed the app instead. -->
    <section class="space-y-2 border-b border-[var(--border-subtle)] pb-6" data-testid="settings-status" aria-label={$localizedText.settings.atAGlance}>
      <!-- The strip has a name of its own, so it does not read as the first block of whichever part is marked above it:
           on a phone «Данные» stood over the folder and the repository while the list marked «Внешний вид». -->
      <p class="text-[length:var(--text-whisper)] font-bold uppercase text-[var(--text-tertiary)] tracking-[0.2em]" data-testid="settings-status-title">{$localizedText.settings.thisComputer}</p>
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.folderLine}</span>
        {#if storage && !storage.folder}
          <span class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.folderRemoteOnly}</span>
        {:else}
          <!-- The folder's own name and its parent, the whole path in the tooltip and in the section below: a path cut
               by `…` in a strip read as a file that failed to open, and `/var/folders/…` in full read as «your notes
               are in a temporary folder». Both made a person close the app. -->
          <code class="min-w-0 truncate text-xs text-[var(--text-primary)]" data-testid="settings-status-folder" title={storage?.folder || ''}>{storage?.folder ? pathTail(shortenHomePath(storage.folder)) : '…'}</code>
          {#if storage?.folder}
            <span class="flex flex-wrap items-baseline gap-x-3">
              {#if settingsCanReveal}
                <Button variant="text" size="sm" class="justify-start px-0 text-xs normal-case" data-testid="settings-status-reveal" on:click={() => window.monosMenu.reveal(storage.folder)}>{$localizedText.settings.showFolderInFinder}</Button>
              {/if}
              <!-- Copying works everywhere, showing in Finder does not: on a phone or over Wi-Fi the reveal has nothing
                   to open. The path itself is one line up, and a person who wants it elsewhere takes it from here. -->
              <Button variant="text" size="sm" class="justify-start px-0 text-xs normal-case" data-testid="settings-status-copy-path" on:click={copyStoragePath}>{storageCopied ? $localizedText.settings.storageCopied : $localizedText.settings.storageCopyPath}</Button>
            </span>
          {/if}
        {/if}
      </div>
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.repoLine}</span>
        {#if !gitStatus?.initialized}
          <span class="text-xs text-[var(--text-tertiary)]" data-testid="settings-status-repo">{$localizedText.settings.repoNotSet}</span>
          <Button variant="text" size="sm" class="px-0 text-xs normal-case underline underline-offset-2" data-testid="settings-status-sync" on:click={() => goToGroupId('settings-sync')}>
            {$localizedText.settings.setUpSync}
          </Button>
        {:else}
          <span class="text-xs text-[var(--text-secondary)]" data-testid="settings-status-repo" title={gitStatus.current_branch ? $localizedText.settings.repoBranch(gitStatus.current_branch) : undefined}>
            {gitStatus.repo || connectedTarget.repo || `${settings.git_owner}/${settings.git_repo}`}{unsentCount > 0 ? `, ${$localizedText.settings.repoUnsent(unsentCount)}` : `, ${$localizedText.settings.repoClean}`}, {gitStatus.last_sync ? $localizedText.settings.lastSync(interfaceDateTime(new Date(gitStatus.last_sync), $locale)) : $localizedText.settings.repoNeverSynced}
          </span>
        {/if}
      </div>
    </section>

    <!-- No heading here: the nav item beside the section already says these two words, and the heading only
         repeated them. Later sections keep theirs, where the heading separates one block from the next. -->
    <section class="space-y-6 scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] lg:scroll-mt-6" id="settings-appearance" data-testid="appearance-section" aria-label={$localizedText.settings.appearance}>
      <div>
        <label for="interface-language" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.interfaceLanguage}</label>
        <FieldControl
          as="select"
          id="interface-language"
          bind:value={$locale}
          on:change={saveSettings}
          options={localeSelectOptions}
          class="appearance-none cursor-pointer select-chevron sm:max-w-xs"
        />
      </div>
      <div>
        <div class="mb-2 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.themeMode}</div>
        <SegmentedControl
          label={$localizedText.settings.themeMode}
          full
          bind:value={$themeMode}
          options={themeModeChoices}
          size="md"
          class="max-sm:!h-[3.25rem]"
          on:change={saveSettings}
        />
      </div>
      <div>
        <div class="mb-2 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.colorTheme}</div>
      <!-- Each theme shows itself: its light and dark page with text and an accent, small enough for one row. -->
      <div class="grid grid-cols-3 gap-2 sm:gap-3 {themeGridClass}">
        {#each Object.entries(themes) as [key, t]}
          <Card
            as="button"
            type="button"
            interactive
            selected={$activeTheme === key}
            padding="none"
            aria-pressed={$activeTheme === key}
            class="p-1.5 text-left"
            on:click={() => { $activeTheme = key; saveSettings(); }}
          >
            <span class="flex h-12 overflow-hidden rounded-ui border border-[var(--monos-hairline)]" aria-hidden="true">
              {#each [t.light, t.dark] as palette}
                <span class="flex flex-1 items-end justify-between gap-1 px-2 pb-1.5" style="background: {palette['--bg-primary']}; color: {palette['--text-primary']};">
                  <span class="text-sm font-bold leading-none">Aa</span>
                  <span class="mb-0.5 h-1 w-3 rounded-ui" style="background: {palette['--blue'] || palette['--yellow'] || palette['--text-secondary']};"></span>
                </span>
              {/each}
            </span>
            <span class="mt-1.5 block truncate px-0.5 text-xs {$activeTheme === key ? 'font-bold text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}">{$localizedText.settings.themeNames?.[key] || t.name}</span>
          </Card>
        {/each}
      </div>
      </div>
      <!-- A writing state in one press: serif, a measure a book would keep, ordinary leading. Four settings a person
           had to find one by one before the first paragraph, and most of them never got there. -->
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2" data-testid="writing-preset">
        <p class="max-w-lg text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.settings.presetWritingHint}</p>
        <Button variant="secondary" size="sm" class="ml-auto shrink-0" on:click={applyWritingPreset}>{$localizedText.settings.presetWriting}</Button>
      </div>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6">
        <div class="min-w-0">
          <label for="font-family" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.font}</label>
          <FieldControl
            as="select"
            id="font-family"
            value={$fontFamily}
            on:change={(e) => { $fontFamily = (e.detail ?? e).target.value; saveSettings(); }}
            options={fontSelectOptions}
            class="appearance-none cursor-pointer select-chevron"
          />
        </div>
        <div class="min-w-0">
          <label for="font-size" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.size}</label>
          <FieldControl
            as="select"
            id="font-size"
            value={$fontSize}
            on:change={(e) => { $fontSize = (e.detail ?? e).target.value; saveSettings(); }}
            options={fontSizeSelectOptions}
            class="appearance-none cursor-pointer select-chevron"
          />
          <p class="mt-1.5 text-xs text-[var(--text-tertiary)]">{$localizedText.settings.sizeHint}</p>
        </div>
      </div>
      <div class="min-w-0">
        <label for="editor-font-size" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.fontSize}</label>
        <FieldControl
          as="select"
          id="editor-font-size"
          value={$editorFontSize}
          on:change={(e) => { $editorFontSize = (e.detail ?? e).target.value; saveSettings(); }}
          options={editorFontSizeSelectOptions}
          class="appearance-none cursor-pointer select-chevron"
        />
        <p class="mt-1.5 text-xs text-[var(--text-tertiary)]">{$localizedText.settings.fontSizeHint}</p>
      </div>
      <div class="min-w-0">
        <label for="tabs-to-spaces" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.tabsToSpaces}</label>
        <FieldControl
          as="select"
          id="tabs-to-spaces"
          bind:value={$tabsToSpaces}
          options={tabsSelectOptions}
          class="appearance-none cursor-pointer select-chevron"
        />
        <p class="mt-1.5 text-xs text-[var(--text-tertiary)]">{$localizedText.settings.tabsToSpacesHint}</p>
      </div>
      <div class="grid gap-4 sm:grid-cols-2">
        <div class="min-w-0">
          <label for="note-mode" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.noteMode}</label>
          <FieldControl
            as="select"
            id="note-mode"
            value={$noteMode}
            on:change={(e) => { $noteMode = (e.detail ?? e).target.value; saveSettings(); }}
            options={noteModeSelectOptions}
            class="appearance-none cursor-pointer select-chevron"
          />
          <p class="mt-1.5 text-xs text-[var(--text-tertiary)]">{$localizedText.settings.noteModeHint}</p>
        </div>
      </div>
      <div class="grid gap-4 sm:grid-cols-2">
        <div class="min-w-0">
          <label for="content-width" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.richEditor.contentWidth}</label>
          <FieldControl
            as="select"
            id="content-width"
            value={$contentWidth}
            on:change={(e) => { $contentWidth = (e.detail ?? e).target.value; saveSettings(); }}
            options={contentWidthSelectOptions}
            class="appearance-none cursor-pointer select-chevron"
          />
        </div>
        <div class="min-w-0">
          <label for="line-height" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.richEditor.lineHeight}</label>
          <FieldControl
            as="select"
            id="line-height"
            value={$lineHeight}
            on:change={(e) => { $lineHeight = (e.detail ?? e).target.value; saveSettings(); }}
            options={lineHeightSelectOptions}
            class="appearance-none cursor-pointer select-chevron"
          />
        </div>
      </div>
    </section>

    <section class="space-y-6 scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] border-t border-[var(--border-subtle)] pt-6 lg:scroll-mt-6" id="settings-data" data-testid="storage-section" use:revealSection={'storage'}>
      <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.storageTitle}</h2>
      <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.storageHint}</p>
      {#if storageStatus === 'remote'}
        <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.storageRemoteOnly}</p>
      {:else if storage}
        <code class="rounded-ui block break-all border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_35%,transparent)] px-4 py-2.5 text-xs text-[var(--text-primary)]" data-testid="storage-folder">{storage.folder}</code>
        {#if storage.unavailable}
          <p role="alert" class="text-xs text-[var(--red-text)]">{$localizedText.settings.storageUnavailable.replace('{folder}', storage.unavailable)}</p>
        {:else if storage.restartRequired}
          <p role="status" class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.storageRestart.replace('{folder}', storage.target)}</p>
        {/if}
        {#if storage.unreadable?.length}
          <p role="alert" class="text-xs text-[var(--red-text)]">{$localizedText.settings.storageUnreadable.replace('{files}', storage.unreadable.join(', '))}</p>
        {/if}
        <div class="flex flex-wrap items-center justify-end gap-2">
          <Button variant="text" size="sm" class="justify-start px-0 text-xs normal-case" data-testid="storage-copy-path" on:click={copyStoragePath}>{storageCopied ? $localizedText.settings.storageCopied : $localizedText.settings.storageCopyPath}</Button>
          {#if storage.folder}
            <Button variant="text" size="sm" class="justify-start px-0 text-xs normal-case" data-testid="storage-reveal" on:click={() => window.monosMenu?.reveal?.(storage.folder)}>{$localizedText.settings.showFolderInFinder}</Button>
          {/if}
          {#if storage.target !== storage.defaultFolder}
            <Button variant="secondary" size="sm" disabled={storageBusy} data-testid="storage-reset" on:click={useDefaultStorage}>{$localizedText.settings.storageReset}</Button>
          {/if}
          <Button variant="secondary" size="sm" disabled={storageBusy} data-testid="storage-choose" on:click={chooseStorage}>{$localizedText.settings.storageChoose}</Button>
        </div>
      {/if}
      {#if storageError}
        <p role="alert" class="text-xs text-[var(--red-text)]">{storageError}</p>
      {/if}
    </section>

    <section class="space-y-6 border-t border-[var(--border-subtle)] pt-6 pb-2">
      <div>
        <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.backup}</h2>
        <p class="mt-2 max-w-2xl text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.settings.backupHint}</p>
      </div>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6">
        <div class="min-w-0">
          <div class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.exportTitle}</div>
          <div class="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
          <Button variant="quiet" size="sm" class="justify-start" data-testid="storage-print-all" on:click={printAllNotes} disabled={isExporting || isImporting}>
            {$localizedText.settings.printAllNotes}
          </Button>
          <Button variant="secondary" size="sm" class="justify-start" data-testid="storage-export" on:click={exportNotes} disabled={isExporting}>
            {isExporting ? $localizedText.settings.exporting : $localizedText.settings.exportNotes}
          </Button>
          </div>
        </div>

        <div class="min-w-0">
          <div id="notes-import-archive-label" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.importTitle}</div>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <input
              id="notes-import-archive"
              bind:this={archiveInput}
              type="file"
              accept=".zip,application/zip,application/x-zip-compressed"
              disabled={isImporting}
              aria-labelledby="notes-import-archive-label"
              on:change={handleImportChange}
              class="sr-only"
            />
            <span class="min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]">{selectedArchiveName || $localizedText.settings.noArchiveSelected}</span>
            <Button variant="secondary" size="sm" class="ml-auto shrink-0 justify-start" data-testid="storage-import" on:click={openArchivePicker} disabled={isImporting}>
              {isImporting ? $localizedText.settings.importing : $localizedText.settings.chooseArchive}
            </Button>
          </div>
        </div>
      </div>

      {#if printStatus}
        <div class="text-xs text-[var(--text-tertiary)]">{printStatus}</div>
      {/if}
      {#if printError}
        <div class="text-xs text-[var(--red-text)]">{printError}</div>
      {/if}
      {#if backupStatus}
        <div class="text-xs text-[var(--green-text)]">{backupStatus}</div>
      {/if}
      {#if backupError}
        <div class="text-xs text-[var(--red-text)]">{backupError}</div>
      {/if}
    </section>

    <!-- GitHub Connection -->
    <section class="space-y-6 scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] border-t border-[var(--border-subtle)] pt-6 lg:scroll-mt-6" id="settings-sync" data-testid="sync-section" use:revealSection={'sync'} use:seenOnce>
      <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.githubConnection}</h2>
      <!-- Said before the fields: three steps are the whole setup, and the idea of a repository stops being a
           threat when the sentence says the repository is the person's own. The five GitHub steps stay behind
           one click, because only the person who does not have a token yet needs them. -->
      <p class="max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">{$localizedText.settings.syncLead}</p>
      <!-- Where the sync stands, in one line: after the setup the person had no way to tell "connected" from
           "waiting for me", and the state lived in a section they had to scroll to. -->
      <p class="flex items-center gap-2 text-xs {gitStatus?.initialized ? 'text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]'}" data-testid="sync-state">
        <span class="h-2 w-2 shrink-0 rounded-full {gitStatus?.initialized ? 'bg-[var(--green)]' : 'bg-[var(--text-tertiary)]'}" aria-hidden="true"></span>
        {gitStatus?.initialized
          ? $localizedText.settings.syncStateConnected(gitStatus.repo || connectedTarget.repo || `${settings.git_owner}/${settings.git_repo}`, gitStatus.last_sync ? relativeDay(gitStatus.last_sync, $locale, { today: $localizedText.app.board.today, yesterday: $localizedText.app.board.yesterday }) : '')
          : $localizedText.settings.syncStatePending}
      </p>

      <!-- Help -->
      <details class="text-xs text-[var(--text-secondary)] group">
        <summary class="min-h-6 cursor-pointer py-1 hover:text-[var(--text-primary)] transition-colors max-sm:min-h-11 max-sm:py-3">{$localizedText.settings.tokenHelp}</summary>
        <div class="mt-3 space-y-2 rounded-ui border border-[var(--border-subtle)] p-3 leading-relaxed">
          <p>{$localizedText.settings.tokenHelpSteps[0]} <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" class="underline hover:opacity-60">{$localizedText.settings.tokenHelpUrl}</a></p>
          {#each $localizedText.settings.tokenHelpSteps.slice(1) as step}
            <p>{step}</p>
          {/each}
          <p class="pt-1 text-[var(--text-tertiary)]">{$localizedText.settings.tokenHelpNoteByPlatform[platform]}</p>
        </div>
      </details>

      <form on:submit|preventDefault={authenticate} class="mt-8 space-y-1.5">
        <p class="mb-1.5 text-[length:var(--text-whisper-lg)] font-bold uppercase tracking-[0.12em] text-[var(--text-secondary)]">{$localizedText.settings.syncStepToken}</p>

        <!-- Signing in without a key. Only in a build that has its own GitHub app: without one the button is
             absent, and the key below is the whole way in. -->
        {#if deviceAvailable}
          <div class="mb-4 rounded-ui border border-[var(--border-subtle)] px-4 py-3" data-testid="device-signin">
            {#if deviceFlow}
              <p class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.deviceCodeLabel}</p>
              <p class="mt-1 font-mono text-2xl tracking-[0.2em] text-[var(--text-primary)]" data-testid="device-user-code">{deviceFlow.userCode}</p>
              <div class="mt-2 flex flex-wrap items-center gap-3" role="status">
                <span class="mr-auto text-xs text-[var(--text-tertiary)] motion-safe:animate-pulse">{$localizedText.settings.deviceWaiting}</span>
                <Button variant="text" size="sm" class="normal-case" on:click={cancelDeviceFlow}>{$localizedText.settings.deviceCancel}</Button>
                <Button variant="text" size="sm" class="normal-case" on:click={() => window.open(deviceFlow.verificationUri, '_blank', 'noopener')}>{$localizedText.settings.deviceOpen}</Button>
              </div>
            {:else}
              <div class="flex flex-wrap items-center justify-between gap-3">
                <p class="min-w-0 flex-1 max-w-md text-xs leading-relaxed text-[var(--text-tertiary)]">{isAuthenticated ? $localizedText.settings.deviceReplaces : $localizedText.settings.deviceHint}</p>
                <Button variant={isAuthenticated ? 'text' : 'secondary'} size="sm" class="shrink-0 {isAuthenticated ? 'normal-case underline underline-offset-2' : ''}" disabled={deviceBusy} on:click={startDeviceFlow}>{isAuthenticated ? $localizedText.settings.deviceSignInInstead : $localizedText.settings.deviceSignIn}</Button>
              </div>
            {/if}
            {#if deviceError}
              <p role="alert" class="mt-2 text-xs text-[var(--red-text)]">{deviceError}</p>
            {/if}
          </div>
        {/if}

        <label for="git-token" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.personalAccessToken}</label>
        <div class="flex gap-3">
          <input type="text" name="username" autocomplete="username" value="token" class="hidden" aria-hidden="true" tabindex="-1" />
          <FieldControl type="password" name="token" id="git-token" autocomplete="new-password" bind:value={settings.git_token} on:input={scheduleTokenCheck} on:change={() => void checkTypedToken()} placeholder={isAuthenticated ? '••••••••••••••••' : $localizedText.settings.tokenPlaceholder} class="flex-1" disabled={isAuthenticated} />
          {#if isAuthenticated}
            <Button variant="text" size="sm" class="shrink-0 text-danger-text" on:click={() => confirmingGitReset = true}>{$localizedText.settings.reset}</Button>
            {#if confirmingGitReset}
              <ConfirmModal
                danger={true}
                title={$localizedText.settings.resetGitTitle}
                message={$localizedText.settings.resetGitMessage}
                confirmLabel={$localizedText.settings.resetGitAction}
                on:confirm={resetGitAuth}
                on:cancel={() => confirmingGitReset = false}
              />
            {/if}
          {:else if isConnecting}
            <!-- The button went away: the key checks itself, and the only thing left to say is that it is doing so. -->
            <span class="shrink-0 self-center text-[length:var(--text-whisper)] uppercase tracking-[0.12em] text-[var(--text-tertiary)]" role="status">{$localizedText.settings.connecting}</span>
          {/if}
        </div>
        {#if !isAuthenticated}
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-[length:var(--text-whisper-lg)] text-[var(--text-tertiary)]">{$localizedText.settings.tokenPasteHint}</p>
            <Button variant="text" size="sm" class="shrink-0 normal-case underline underline-offset-2" on:click={openTokenPage}>{$localizedText.settings.tokenOpenPage}</Button>
          </div>
        {/if}
      </form>

      {#if repoSafety && !repoSafety.safe}
        <div class="rounded-ui border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-4 py-3">
          <p class="text-sm font-bold text-[var(--red-text)]">{$localizedText.settings.publicRepoTitle}</p>
          <p class="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.settings.publicRepoHint}</p>
        </div>
      {/if}

      {#if repoSafety && repoSafety.canPush === false}
        <div class="rounded-ui border border-[color-mix(in_srgb,var(--red)_35%,transparent)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-4 py-3" data-testid="read-only-token">
          <p class="text-sm font-bold text-[var(--red-text)]">{$localizedText.settings.readOnlyTokenTitle}</p>
          <p class="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.settings.readOnlyTokenHint}</p>
        </div>
      {/if}

      {#if scopeWarnings.length}
        <div class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_35%,transparent)] px-4 py-3">
          <p class="text-xs font-bold text-[var(--text-primary)]">{$localizedText.settings.tokenScopeTitle}</p>
          <ul class="mt-1.5 space-y-1 text-xs leading-relaxed text-[var(--text-secondary)]">
            {#each scopeWarnings as warning}
              <li><code class="text-[var(--text-primary)]">{warning.scope}</code>: {warning.why}</li>
            {/each}
          </ul>
          <p class="mt-2 text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.settings.tokenScopeHint}</p>
        </div>
      {/if}

      {#if gitError}
        <div class="text-xs rounded-ui bg-[var(--bg-secondary)] px-3 py-2 text-[var(--red-text)]">{gitError}</div>
      {/if}

      <div class="grid grid-cols-2 gap-6">
        <div class="col-span-2">
          <p class="mb-1.5 text-[length:var(--text-whisper-lg)] font-bold uppercase tracking-[0.12em] text-[var(--text-secondary)]">{$localizedText.settings.syncStepRepo}</p>
        </div>
        <div>
          <label for="git-owner" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.owner}</label>
          <FieldControl type="text" id="git-owner" bind:value={settings.git_owner} placeholder={$localizedText.settings.ownerPlaceholder} class={isAuthenticated ? 'opacity-50' : ''} disabled={isAuthenticated} />
          {#if settings.git_owner}
            <!-- The login comes from the key, and a grey field with a name in it looks like something still to fill
                 in. Say where it came from, once, in small type. -->
            <p class="mt-1.5 text-[length:var(--text-whisper-lg)] text-[var(--text-tertiary)]">{$localizedText.settings.ownerFromKey}</p>
          {/if}
        </div>
        <div>
          <label for="git-repository" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.repository}</label>
          <FieldControl
            as="select"
            id="git-repository"
            bind:value={settings.git_repo}
            on:change={onRepoChange}
            options={gitRepoSelectOptions}
            class="appearance-none cursor-pointer select-chevron"
            disabled={!gitRepos.length}
          />
        </div>
      </div>

      <!-- One button instead of five GitHub steps: a key allowed to create repositories makes one here. -->
      <div class="rounded-ui border border-[var(--border-subtle)] px-4 py-3" data-testid="create-repo">
        <p class="text-xs font-bold uppercase tracking-[0.12em] text-[var(--text-secondary)]">{$localizedText.settings.createRepoLabel}</p>
        <p class="mt-1 max-w-xl text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.settings.createRepoHint}</p>
        <div class="mt-3 flex flex-wrap items-center justify-end gap-3">
          <label for="new-repo-name" class="sr-only">{$localizedText.settings.createRepoNameLabel}</label>
          <div class="min-w-48 flex-1">
            <FieldControl id="new-repo-name" type="text" maxlength="100" bind:value={newRepoName} placeholder="monos-notes" />
          </div>
          <Button variant="secondary" size="sm" class="shrink-0" disabled={creatingRepo || !newRepoName.trim()} on:click={createRepository}>
            {creatingRepo ? $localizedText.settings.createRepoBusy : $localizedText.settings.createRepoAction}
          </Button>
        </div>
        {#if createRepoError}
          <p role="alert" class="mt-2 text-xs text-[var(--red-text)]">{createRepoError}</p>
        {/if}
        {#if createRepoMessage}
          <p role="status" class="mt-2 text-xs text-[var(--green-text,var(--text-secondary))]">{createRepoMessage}</p>
        {/if}
      </div>

      <div class="grid grid-cols-2 gap-6">
        <div class="col-span-2">
          <p class="mb-1.5 text-[length:var(--text-whisper-lg)] font-bold uppercase tracking-[0.12em] text-[var(--text-secondary)]">{$localizedText.settings.syncStepDevice}</p>
        </div>
        <div>
          <label for="device-name" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.deviceName}</label>
          <FieldControl id="device-name" type="text" maxlength="40" bind:value={settings.device_name} on:change={saveDeviceName} placeholder={$localizedText.settings.devicePlaceholder} />
          <p class="mt-1.5 text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{$localizedText.settings.deviceNameHint}</p>
        </div>
      </div>

      <!-- Git's word for a version line: most people never change it, so it waits one click away. -->
      <details class="text-xs text-[var(--text-secondary)]" data-testid="git-advanced">
        <summary class="min-h-6 cursor-pointer py-1 hover:text-[var(--text-primary)] transition-colors max-sm:min-h-11 max-sm:py-3">{$localizedText.settings.gitAdvanced}</summary>
        <div class="mt-3 max-w-sm">
          <label for="git-branch" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.branch}</label>
          <FieldControl
            as="select"
            id="git-branch"
            bind:value={settings.git_branch}
            on:change={saveSettings}
            options={gitBranchSelectOptions}
            class="appearance-none cursor-pointer select-chevron"
          />
          <p class="mt-1.5 text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{$localizedText.settings.branchHint}</p>
        </div>
      </details>

      <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <ConnectStatus
          phase={connectPhase}
          repo={connectedTarget.repo}
          branch={connectedTarget.branch}
          seconds={connectSeconds}
          message={connectMessage}
          connectedRepo={gitStatus?.initialized ? gitStatus.repo : ''}
          connectedBranch={gitStatus?.branch || ''}
        />
        <Button
          variant="primary"
          size="md"
          on:click={setupGitRepo}
          disabled={isSettingUp || !(settings.git_token || gitTokenStored) || !getSelectedRepoFullName()}
        >
          {isSettingUp ? $localizedText.settings.connecting : $localizedText.settings.connectRepository}
        </Button>
      </div>
      <p class="text-xs leading-relaxed text-[var(--text-tertiary)]" data-testid="upload-notice">
        {settings.git_auto_upload ? $localizedText.settings.autoUploadNotice(settings.git_auto_sync_minutes) : $localizedText.settings.manualUploadNotice}
      </p>
    </section>

    <!-- Sync Settings -->
    <section class="space-y-6 border-t border-[var(--border-subtle)] pt-6">
      <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.syncSettings}</h2>

      <div class="grid grid-cols-2 gap-6">
        <div>
          <label for="auto-sync-minutes" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.autoSyncEvery}</label>
          <div class="flex items-center gap-3"><FieldControl id="auto-sync-minutes" type="number" min="1" max="1440" bind:value={settings.git_auto_sync_minutes} on:change={saveAutoSync} /><span class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.minutesUnit}</span></div>
          <p class="text-[length:var(--text-whisper)] text-[var(--text-secondary)] mt-1">{$localizedText.settings.autoSyncHint}</p>
        </div>
      </div>

      <details class="text-xs text-[var(--text-secondary)]" data-testid="commit-advanced">
        <summary class="min-h-6 cursor-pointer py-1 hover:text-[var(--text-primary)] transition-colors max-sm:min-h-11 max-sm:py-3">{$localizedText.settings.commitAdvanced}</summary>
        <div class="mt-3 max-w-sm">
          <label for="git-commit-message" class="block text-xs text-[var(--text-secondary)] mb-1.5">{$localizedText.settings.commitMessage}</label>
          <FieldControl id="git-commit-message" type="text" bind:value={settings.git_commit_message} on:change={saveSettings} />
          <p class="mt-1.5 text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{$localizedText.settings.commitMessageHint}</p>
        </div>
      </details>

      <div class="flex flex-col items-start gap-3">
        <Checkbox id="git-auto-upload" bind:checked={settings.git_auto_upload} on:change={saveAutoSync}>
          {$localizedText.settings.autoUpload}
        </Checkbox>
        <Checkbox id="git-auto-upload-quit" bind:checked={settings.git_auto_upload_quit} on:change={saveAutoSync}>
          {$localizedText.settings.autoUploadOnQuit}
        </Checkbox>
      </div>
    </section>

    {#if gitStatus?.initialized}
    <!-- Status & Sync -->
    <section class="space-y-6 border-t border-[var(--border-subtle)] pt-6">
      <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.statusAndSync}</h2>

      <div class="border rounded-ui border border-[var(--border-subtle)] p-4">
        {#if isCheckingStatus}
          <div class="text-xs motion-safe:animate-pulse text-[var(--text-secondary)]">{$localizedText.settings.checking}</div>
        {:else if gitStatus?.initialized}
          <div class="flex items-center justify-between">
            <div class="space-y-1.5 text-sm">
              <div class="flex items-center gap-2.5">
                <span class="w-2 h-2 rounded-full" class:bg-[var(--green)]={gitStatus.status === 'clean'} class:bg-[var(--yellow)]={gitStatus.status === 'dirty' || gitStatus.ahead > 0} class:bg-[var(--red)]={gitStatus.status === 'conflict' || gitStatus.behind > 0}></span>
                <span class="font-medium">{gitStatus.current_branch}</span>
                <span class="text-[var(--text-secondary)]">{$localizedText.settings[gitStatus.status] || gitStatus.status}</span>
              </div>
              {#if gitStatus.ahead > 0}<div class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.ahead(gitStatus.ahead)}</div>{/if}
              {#if gitStatus.behind > 0}<div class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.behind(gitStatus.behind)}</div>{/if}
              {#if gitStatus.status === 'conflict'}<div class="text-xs text-[var(--red-text)]">{$localizedText.settings.conflictStatus}</div>{/if}
              {#if gitStatus.last_sync}<div class="text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{$localizedText.settings.lastSync(relativeDay(gitStatus.last_sync, $locale, { today: $localizedText.app.board.today, yesterday: $localizedText.app.board.yesterday }))}</div>{/if}
            </div>
            <Button variant="text" size="md" on:click={handleSync} data-testid="sync-now" disabled={isSyncing || $editorState.saving || $editorState.dirty}>
              {isSyncing
                ? $localizedText.settings.syncing
                : unsentCount > 0
                  ? $localizedText.settings.syncSendFiles(unsentCount)
                  : $localizedText.settings.syncNow}
            </Button>
          </div>
        {:else if gitStatus && !gitStatus.initialized}
          <div class="text-sm text-[var(--text-secondary)]">{$localizedText.settings.notInitialized}</div>
        {:else}
          <div class="text-sm text-[var(--text-secondary)]">{$localizedText.settings.loadingStatus}</div>
        {/if}
      </div>

      <div class="flex flex-wrap items-center justify-end gap-4 text-xs">
        <Button variant="text" size="sm" on:click={checkGitStatus}>{$localizedText.settings.refreshStatus}</Button>
        {#if gitConflicts.length > 0}
          <Button variant="text" size="sm" on:click={loadConflicts}>{$localizedText.settings.viewConflicts}</Button>
        {/if}
      </div>
    </section>

    {/if}

    <section class="space-y-6 scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] border-t border-[var(--border-subtle)] pt-6 lg:scroll-mt-6" id="settings-devices" data-testid="devices-section">
      <div class="space-y-6" data-testid="lan-section">
      <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.lanTitle}</h2>
      <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.lanHint}</p>
      <!-- Said before the switch, at reading size: the risk is part of the decision, not a footnote after it. -->
      <div role="note" data-testid="lan-security" class="flex max-w-2xl gap-3 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 py-3">
        <ShieldAlert size="20" strokeWidth="1.7" class="mt-0.5 shrink-0 text-[var(--text-primary)]" aria-hidden="true" />
        <p class="text-sm leading-relaxed text-[var(--text-primary)]">{$localizedText.settings.lanSecurity}</p>
      </div>
      {#if lanStatus === 'remote'}
        <p class="text-xs text-[var(--text-tertiary)]" data-testid="lan-remote">{$localizedText.settings.lanRemoteOnly}</p>
      {:else if lanStatus === 'error'}
        <p class="text-xs text-[var(--red-text)]">{$localizedText.settings.lanLoadFailed}</p>
      {:else if lanStatus === 'ready'}
        {#key lanCheckboxNonce}
        <Checkbox id="lan-enabled" checked={lan.enabled} disabled={lanBusy} on:change={(event) => toggleLanAccess(event.target.checked)}>
          {$localizedText.settings.lanToggle}
        </Checkbox>
        {/key}
        {#if lan.enabled}
          {#if lan.urls.length}
            <div class="space-y-2" data-testid="lan-urls">
              <div class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.lanUrlsTitle}</div>
              {#each lan.urls as url (url)}
                <div class="flex gap-2">
                  <FieldControl
                    type="text"
                    readonly
                    value={url}
                    aria-label={$localizedText.settings.lanUrlsTitle}
                    on:focus={(event) => event.target?.select?.()}
                    class="font-mono text-xs"
                  />
                  <Button variant="text" size="md" on:click={() => copyLanUrl(url)} class="shrink-0">{$localizedText.settings.lanCopy}</Button>
                  {#if lan.urls.length > 1}
                    <Button
                      variant={shownQrUrl === url ? 'secondary' : 'text'}
                      size="md"
                      aria-pressed={shownQrUrl === url}
                      on:click={() => qrUrl = url}
                      class="shrink-0 {shownQrUrl === url ? 'ui-selected' : ''}"
                    >{$localizedText.settings.lanShowQr}</Button>
                  {/if}
                </div>
              {/each}
              {#if shownQrUrl}
                <figure class="flex flex-col items-start gap-3 pt-2 sm:flex-row sm:items-center sm:gap-4">
                  <!-- Black on white whatever the theme: some phone cameras do not read an inverted code. -->
                  <svg
                    viewBox="0 0 {shownQr.size} {shownQr.size}"
                    class="h-40 w-40 shrink-0 rounded-ui bg-[var(--monos-qr-bg)]"
                    role="img"
                    aria-label={$localizedText.settings.lanQrLabel(shownQrUrl)}
                    shape-rendering="crispEdges"
                    data-testid="lan-qr"
                  ><path d={shownQr.path} fill="var(--monos-qr-ink)" /></svg>
                  <figcaption class="max-w-xs text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.settings.lanQrHint}</figcaption>
                </figure>
              {/if}
            </div>
          {:else}
            <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.lanNoNetwork}</p>
          {/if}
          <div class="flex justify-end">
            <Button variant="secondary" size="sm" disabled={lanBusy} data-testid="lan-renew" on:click={() => confirmingLanRenew = true}>{$localizedText.settings.lanRenew}</Button>
          </div>
        {/if}
        {#if lan.restartRequired}
          <p role="status" class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.lanRestart}</p>
        {/if}
        {#if lanNotice}
          <p role="status" class="text-xs text-[var(--green-text)]">{lanNotice}</p>
        {/if}
        {#if lanError}
          <p role="alert" class="text-xs text-[var(--red-text)]">{lanError}</p>
        {/if}
      {/if}
      {#if confirmingLanRenew}
        <ConfirmModal
          danger={true}
          title={$localizedText.settings.lanRenewTitle}
          message={$localizedText.settings.lanRenewMessage}
          confirmLabel={$localizedText.settings.lanRenewAction}
          on:confirm={renewLanToken}
          on:cancel={() => confirmingLanRenew = false}
        />
      {/if}
      </div>

      <div class="space-y-4 border-t border-[var(--border-subtle)] pt-6" data-testid="mcp-section">
        <div class="space-y-1">
          <h3 class="text-sm font-bold text-[var(--text-primary)]">{$localizedText.settings.mcpTitle}</h3>
          <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.mcpHint}</p>
        </div>
        <div role="note" class="flex max-w-2xl gap-3 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 py-3">
          <ShieldAlert size="20" strokeWidth="1.7" class="mt-0.5 shrink-0 text-[var(--text-primary)]" aria-hidden="true" />
          <p class="text-sm leading-relaxed text-[var(--text-primary)]">{$localizedText.settings.mcpSecurity}</p>
        </div>
        {#if mcpStatus === 'remote'}
          <p class="text-xs text-[var(--text-tertiary)]" data-testid="mcp-remote">{$localizedText.settings.mcpRemoteOnly}</p>
        {:else if mcpStatus === 'error'}
          <p class="text-xs text-[var(--red-text)]">{$localizedText.settings.mcpLoadFailed}</p>
        {:else if mcpStatus === 'ready'}
          {#key mcpCheckboxNonce}
          <Checkbox id="mcp-enabled" checked={mcp.enabled} disabled={mcpBusy} on:change={(event) => toggleMcp(event.target.checked)}>
            {$localizedText.settings.mcpToggle}
          </Checkbox>
          {/key}
          {#if mcp.enabled}
            <div class="space-y-3" data-testid="mcp-connection">
              <div class="space-y-1">
                <div class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.mcpEndpoint}</div>
                <div class="flex gap-2">
                  <FieldControl type="text" readonly value={mcp.url} aria-label={$localizedText.settings.mcpEndpoint} class="font-mono text-xs" />
                  <Button variant="text" size="md" class="shrink-0" on:click={() => copyMcp(mcp.url, 'url')}>{mcpCopied === 'url' ? $localizedText.settings.mcpCopied : $localizedText.settings.mcpCopy}</Button>
                </div>
              </div>
              <div class="space-y-1">
                <div class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.mcpToken}</div>
                <div class="flex gap-2">
                  <FieldControl type="text" readonly value={mcp.token} aria-label={$localizedText.settings.mcpToken} class="font-mono text-xs" />
                  <Button variant="text" size="md" class="shrink-0" on:click={() => copyMcp(mcp.token, 'token')}>{mcpCopied === 'token' ? $localizedText.settings.mcpCopied : $localizedText.settings.mcpCopy}</Button>
                </div>
              </div>
              {#if mcp.stdioCommand}
                <div class="space-y-1">
                  <div class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.mcpStdio}</div>
                  <div class="flex gap-2">
                    <FieldControl type="text" readonly value={mcp.stdioCommand} aria-label={$localizedText.settings.mcpStdio} class="font-mono text-xs" />
                    <Button variant="text" size="md" class="shrink-0" on:click={() => copyMcp(mcp.stdioCommand, 'stdio')}>{mcpCopied === 'stdio' ? $localizedText.settings.mcpCopied : $localizedText.settings.mcpCopy}</Button>
                  </div>
                  <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.mcpStdioHint}</p>
                </div>
              {/if}
              <div class="flex justify-end">
                <Button variant="secondary" size="sm" disabled={mcpBusy} data-testid="mcp-renew" on:click={() => confirmingMcpRenew = true}>{$localizedText.settings.mcpRenew}</Button>
              </div>
            </div>
          {/if}
          {#if mcpNotice}
            <p role="status" class="text-xs text-[var(--green-text)]">{mcpNotice}</p>
          {/if}
          {#if mcpError}
            <p role="alert" class="text-xs text-[var(--red-text)]">{mcpError}</p>
          {/if}
          <a
            href="https://github.com/aa-blinov/monos/blob/master/docs/MCP.md"
            target="_blank"
            rel="noreferrer"
            class="inline-block text-xs underline text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >{$localizedText.settings.mcpDocs}</a>
        {/if}
        {#if confirmingMcpRenew}
          <ConfirmModal
            danger={true}
            title={$localizedText.settings.mcpRenewTitle}
            message={$localizedText.settings.mcpRenewMessage}
            confirmLabel={$localizedText.settings.mcpRenewAction}
            on:confirm={renewMcpToken}
            on:cancel={() => confirmingMcpRenew = false}
          />
        {/if}
      </div>

      {#if localDesktopBridge}
        <div class="space-y-3 border-t border-[var(--border-subtle)] pt-6" data-testid="local-desktop-cloud-section">
          <div class="space-y-1">
            <h3 class="text-sm font-bold text-[var(--text-primary)]">{$localizedText.cloud.desktop.switchToCloud}</h3>
            <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.cloud.desktop.hint}</p>
          </div>
          <form class="flex flex-wrap items-end justify-end gap-2" on:submit|preventDefault={switchLocalDesktopToCloud}>
            <label for="local-desktop-cloud-url" class="min-w-56 flex-1 space-y-1">
              <span class="text-xs text-[var(--text-secondary)]">{$localizedText.cloud.desktop.serverLabel}</span>
              <FieldControl
                id="local-desktop-cloud-url"
                type="url"
                bind:value={desktopCloudUrl}
                on:input={() => { desktopCloudUrlDirty = true; }}
                placeholder={$localizedText.cloud.desktop.serverPlaceholder}
                disabled={desktopCloudBusy}
              />
            </label>
            <Button variant="secondary" size="sm" type="submit" disabled={desktopCloudBusy}>
              {$localizedText.cloud.desktop.switchToCloud}
            </Button>
          </form>
          {#if desktopCloudError}
            <p role="alert" class="text-xs text-[var(--red-text)]">{desktopCloudError}</p>
          {/if}
        </div>
      {/if}
    </section>

    <!-- Conflicts -->
    {#if gitConflicts.length > 0}
      <section class="space-y-4 pt-2" use:revealWhenAsked>
        <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.conflicts(gitConflicts.length)}</h2>
        <div class="border rounded-ui border border-[var(--border-subtle)] p-4 space-y-2 max-h-48 overflow-y-auto">
          <!-- A note is resolved in the note, part by part; only other files take a whole side here. -->
          {#each gitConflicts as conflict}
            <div class="flex items-center justify-between gap-4 py-1 text-sm border-b border-[var(--border-subtle)] last:border-0">
              <span class="truncate font-mono text-xs">{getConflictLabel(conflict)}</span>
              {#if String(conflict).endsWith('.md')}
                <Button variant="text" size="sm" data-testid="settings-open-conflict" class="shrink-0" on:click={() => dispatch('navigate', { path: conflictNotePath(conflict), name: String(conflict).split('/').pop(), isDir: false })}>{$localizedText.settings.openConflictNote}</Button>
              {/if}
            </div>
          {/each}
        </div>
        {#if fileConflictDetails.length > 0}
          <div class="flex justify-end">
            <Button variant="text" size="md" on:click={openConflictResolver}>
              {$localizedText.settings.resolveFileConflicts}
            </Button>
          </div>
        {/if}
      </section>
    {/if}

    <!-- The agent is for people who run one in the terminal: after what everyone needs (look, data, sync, devices). -->
    {#if terminalBridge}
      <div id="settings-agent" class="scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] border-t border-[var(--border-subtle)] pt-6 lg:scroll-mt-6">
        <AgentSettings />
      </div>
    {/if}

    <details class="group scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] space-y-8 border-t border-[var(--border-subtle)] pt-6 lg:scroll-mt-6" id="settings-more" data-testid="advanced-settings" on:toggle={loadAdvancedReports}>
      <summary class="flex cursor-pointer list-none items-center justify-between gap-6 [&::-webkit-details-marker]:hidden after:shrink-0 after:text-lg after:leading-none after:text-[var(--text-secondary)] after:content-['+'] group-open:after:content-['−']">
        <span class="block">
          <span class="block text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.advanced}</span>
          <span class="mt-2 block max-w-2xl text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.settings.advancedHint}</span>
        </span>
      </summary>
      <section class="space-y-6" data-testid="publish-section">
        <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.publishTitle}</h2>
        <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.publishHint}</p>
        <form class="space-y-2" on:submit|preventDefault={publishNotes}>
          <label for="publish-folder" class="block space-y-1">
            <span class="text-xs text-[var(--text-secondary)]">{$localizedText.settings.publishFolder}</span>
            <FieldControl
              id="publish-folder"
              type="text"
              bind:value={publishFolder}
              placeholder="/Users/you/Sites"
              aria-describedby="publish-folder-hint"
              data-testid="publish-folder"
            />
          </label>
          <p id="publish-folder-hint" class="text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{$localizedText.settings.publishFolderHint}</p>
          <div class="flex justify-end">
            <Button type="submit" variant="secondary" size="sm" disabled={publishBusy || !publishFolder.trim()} data-testid="publish-button">{publishBusy ? $localizedText.settings.publishing : $localizedText.settings.publishButton}</Button>
          </div>
        </form>
        {#if publishStatus}
          <p role="status" class="text-xs text-[var(--green-text)] break-all">{publishStatus}</p>
        {/if}
        {#if publishError}
          <p role="alert" class="text-xs text-[var(--red-text)]">{publishError}</p>
        {/if}
      </section>


      <section class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0 space-y-1">
            <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.attachmentsTitle}</h2>
            <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.attachmentsMoved}</p>
          </div>
          <Button variant="text" size="md" class="shrink-0" data-testid="settings-open-attachments" on:click={() => dispatch('openAttachments')}>{$localizedText.settings.attachmentsOpen}</Button>
        </div>
      </section>

      <section class="space-y-6">
        <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.connectionsTitle}</h2>
        {#if connectionStatus === 'loading'}
          <div class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.connectionsLoading}</div>
        {:else if connectionStatus === 'error'}
          <div class="text-xs text-[var(--red-text)]">{$localizedText.settings.connectionsError}</div>
        {:else if connectionReport.broken.length + connectionReport.orphanCount + connectionReport.staleCount + connectionReport.conflictCopyCount === 0}
          <div class="text-xs text-[var(--text-tertiary)]">{$localizedText.settings.connectionsClean}</div>
        {:else}
          {#if connectionReport.broken.length > 0}
            <h3 class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.2em]">{$localizedText.settings.brokenLinks}, {connectionReport.broken.length}</h3>
            <ul class="rounded-ui max-h-64 divide-y divide-[var(--border-subtle)] overflow-y-auto border border-[var(--border-subtle)]" data-testid="broken-links">
              {#each connectionReport.broken as item (item.target)}
                <li class="flex items-center justify-between gap-3 px-3 py-2">
                  <span class="min-w-0 truncate text-xs text-[var(--text-primary)]">[[{item.target}]]</span>
                  <Button variant="quiet" size="sm" class="min-w-0 shrink" on:click={() => openNote(item.sources[0])}><span class="min-w-0 truncate">{$localizedText.settings.brokenLinkFrom.replace('{note}', noteNameOf(item.sources[0]))}</span></Button>
                </li>
              {/each}
            </ul>
          {/if}
          {#if connectionReport.orphanCount > 0}
            <h3 class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.2em]">{$localizedText.settings.orphanNotes}, {connectionReport.orphanCount}</h3>
            <ul class="rounded-ui max-h-64 divide-y divide-[var(--border-subtle)] overflow-y-auto border border-[var(--border-subtle)]" data-testid="orphan-notes">
              {#each connectionReport.orphans as item (item.path)}
                <li>
                  <Button variant="text" size="sm" class="w-full justify-start px-3 normal-case" on:click={() => openNote(item.path)}><span class="min-w-0 truncate">{item.title}</span></Button>
                </li>
              {/each}
            </ul>
            {#if connectionReport.orphanCount > connectionReport.orphans.length}
              <div class="text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{$localizedText.settings.moreItems.replace('{count}', connectionReport.orphanCount - connectionReport.orphans.length)}</div>
            {/if}
          {/if}
          {#if connectionReport.staleCount > 0}
            <h3 class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.2em]">{$localizedText.settings.staleNotes.replace('{days}', connectionReport.staleDays)}, {connectionReport.staleCount}</h3>
            <ul class="rounded-ui max-h-64 divide-y divide-[var(--border-subtle)] overflow-y-auto border border-[var(--border-subtle)]" data-testid="stale-notes">
              {#each connectionReport.stale as item (item.path)}
                <li>
                  <Button variant="text" size="sm" class="w-full justify-between gap-3 px-3 normal-case" on:click={() => openNote(item.path)}>
                    <span class="min-w-0 truncate text-[var(--text-primary)]">{item.title}</span>
                    <span class="shrink-0 text-[var(--text-tertiary)]">{$localizedText.settings.staleSince.replace('{date}', isoDate(new Date(item.lastActivity)))}</span>
                  </Button>
                </li>
              {/each}
            </ul>
          {/if}
          {#if connectionReport.conflictCopyCount > 0}
            <h3 class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.2em]">{$localizedText.settings.conflictCopies}, {connectionReport.conflictCopyCount}</h3>
            <ul class="rounded-ui max-h-64 divide-y divide-[var(--border-subtle)] overflow-y-auto border border-[var(--border-subtle)]" data-testid="conflict-copies">
              {#each connectionReport.conflictCopies as item (item.path)}
                <li class="flex items-center justify-between gap-3 px-3 py-2">
                  <Button variant="quiet" size="sm" class="min-w-0 justify-start px-0 text-left" on:click={() => openNote(item.path)}><span class="min-w-0 truncate">{item.title}</span></Button>
                  <span class="hidden min-w-0 truncate text-[length:var(--text-whisper)] text-[var(--text-tertiary)] sm:block">
                    {item.kind === 'duplicate'
                      ? $localizedText.settings.conflictSameText.replace('{original}', noteNameOf(item.original))
                      : $localizedText.settings.conflictCopyOf.replace('{original}', noteNameOf(item.original))}
                  </span>
                  {#if item.kind === 'conflict'}
                    <Button variant="text" size="sm" data-testid="conflict-copy-merge" class="shrink-0" on:click={() => { copyToMerge = item; copyMergeNotice = ''; }}>{$localizedText.settings.conflictMerge}</Button>
                  {/if}
                  <Button variant="text" size="sm" data-testid="conflict-copy-trash" class="shrink-0 !text-[var(--red-text)]" on:click={() => copyToTrash = item}>{$localizedText.settings.conflictTrash}</Button>
                </li>
              {/each}
            </ul>
            {#if connectionReport.conflictCopyCount > connectionReport.conflictCopies.length}
              <div class="text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{$localizedText.settings.moreItems.replace('{count}', connectionReport.conflictCopyCount - connectionReport.conflictCopies.length)}</div>
            {/if}
            {#if copyError}
              <p role="alert" class="text-xs text-[var(--red-text)]">{copyError}</p>
            {/if}
          {/if}
        {/if}
        {#if copyMergeNotice}
          <p role="status" class="text-xs text-[var(--text-secondary)]" data-testid="conflict-copy-merge-notice">{copyMergeNotice}</p>
        {/if}
        {#if copyToMerge}
          <ConflictCopyMergeModal
            item={copyToMerge}
            on:close={() => copyToMerge = null}
            on:applied={conflictCopyMerged}
          />
        {/if}
        {#if copyToTrash}
          <ConfirmModal
            danger={true}
            title={$localizedText.settings.conflictTrashTitle}
            message={$localizedText.settings.conflictTrashMessage.replace('{original}', noteNameOf(copyToTrash.original))}
            confirmLabel={$localizedText.settings.conflictTrashAction}
            on:confirm={trashConflictCopy}
            on:cancel={() => copyToTrash = null}
          />
        {/if}
      </section>


      <!-- Backup -->


      <!-- Web clipper -->
      <section class="space-y-6 border-t border-[var(--border-subtle)] pt-6 pb-2">
        <div>
          <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.clipper}</h2>
          <p class="mt-2 max-w-2xl text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.settings.clipperHint}</p>
        </div>
        <div class="flex justify-end">
          <Button variant="text" size="md" on:click={revealClipperToken} disabled={showClipperToken}>{$localizedText.settings.clipperShowToken}</Button>
        </div>
        {#if showClipperToken}
          <div class="space-y-1">
            <div class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.settings.clipperEndpoint}</div>
            <code class="rounded-ui block break-all border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_35%,transparent)] px-4 py-2.5 text-xs text-[var(--text-primary)]">{window.location.origin}</code>
            <div class="text-[length:var(--text-whisper)] uppercase text-[var(--text-tertiary)] tracking-[0.12em]">{$localizedText.settings.clipperTokenLabel}</div>
            <code class="rounded-ui block break-all border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_35%,transparent)] px-4 py-2.5 text-xs text-[var(--text-primary)]">{clipperToken}</code>
          </div>
        {/if}
        {#if clipperError}
          <div class="text-xs text-[var(--red-text)]">{clipperError}</div>
        {/if}
      </section>



    </details>

    <!-- The guide lives in the Help; Settings only points to it. Its own part, last: a person looking for
         instructions should not have to read the rest of Settings first. -->
    <section id="settings-help" data-testid="settings-help" class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] border-t border-[var(--border-subtle)] pt-6 lg:scroll-mt-6">
      <div class="min-w-0">
        <h2 class="text-xs uppercase font-bold text-[var(--text-secondary)] tracking-[0.2em]">{$localizedText.settings.helpTitle}</h2>
        <p class="mt-2 max-w-2xl text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.settings.helpText}</p>
      </div>
      <Button variant="text" size="sm" data-testid="settings-open-help" on:click={() => dispatch('openHelp')}>{$localizedText.settings.helpOpen}</Button>
    </section>

    <footer class="border-t border-[var(--border-subtle)] pt-4 pb-1 text-left text-[length:var(--text-whisper)] uppercase text-[var(--text-secondary)] tracking-[0.12em]">
      <span class="text-[var(--text-tertiary)]">{$localizedText.settings.version} {appVersion}</span>
    </footer>

    </div>
    </div>

  </div>
</div>

{#if showConflictResolver && fileConflictDetails.length > 0}
  <ConflictResolver
    conflicts={fileConflictDetails}
    currentIndex={conflictIndex}
    busy={conflictBusy}
    on:resolve={handleConflictResolve}
    on:done={() => { showConflictResolver = false; }}
  />
{/if}

<style>
  :global(.settings-flash) { background: color-mix(in srgb, var(--yellow) 14%, transparent); transition: background-color 0.6s ease; }
</style>
