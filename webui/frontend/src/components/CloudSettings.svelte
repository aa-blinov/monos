<script>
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
    SegmentedControl,
    SelectField,
    Separator,
    TextField,
  } from '@monos/ui';
  import { ShieldAlert } from 'lucide-svelte';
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
  import {
    activeTheme,
    themeMode,
    fontFamily,
    fontSize,
    editorFontSize,
    tabsToSpaces,
    lineHeight,
    contentWidth,
  } from '../stores.js';
  import { noteMode } from '../lib/note-mode.js';
  import { exportNotesArchive, importNotesArchive, previewNotesImport } from '../lib/backup.js';
  import { cloudErrorText, cloudSession, invite, logout } from '../lib/cloud/session.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';

  function saveCloudPreference(patch) {
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode === 'cloud') {
        void runtime.adapter.cloudPut('/api/cloud/preferences', patch).catch(() => {});
      }
    } catch {
      // ignore when runtime is unavailable
    }
  }

  const dispatch = createEventDispatcher();

  let activeSection = 'cloud-settings-appearance';
  let scroller;
  let navLockUntil = 0;
  let activeRaf = 0;
  let exportBusy = false;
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

  let mcp = { enabled: false, hasToken: false, tokenPrefix: null, url: '', updatedAt: null };
  let mcpIssuedToken = '';
  let mcpStatus = 'loading';
  let mcpBusy = false;
  let mcpError = '';
  let mcpCheckboxNonce = 0;
  let mcpCopied = '';
  let mcpCopyTimer;
  let confirmingMcpRenew = false;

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
  ];

  $: mcpSnippet = JSON.stringify({
    mcpServers: {
      'monos-cloud': {
        url: mcp.url || (typeof window !== 'undefined' ? `${window.location.origin}/mcp` : ''),
        headers: {
          Authorization: `Bearer ${mcpIssuedToken || '<YOUR_MCP_TOKEN>'}`,
        },
      },
    },
  }, null, 2);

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
    { value: 'source', label: $localizedText.settings.noteModeSource },
  ];

  $: user = $cloudSession.user;
  $: isOwner = user?.role === 'owner';
  $: roleLabel = isOwner ? $localizedText.cloud.settings.roleOwner : $localizedText.cloud.settings.roleMember;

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
    activeSection = current;
  }

  function goToSection(event) {
    const id = event.detail;
    const node = document.getElementById(id);
    if (!node) return;
    activeSection = id;
    navLockUntil = Date.now() + 1000;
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

  function onLocaleChange(event) {
    const next = event?.currentTarget?.value ?? event?.target?.value;
    if (isSupportedLocale(next)) locale.set(next);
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
      dataStatus = $localizedText.cloud.settings.importDone(importedCount);
      pendingFile = null;
      importPreview = null;
      dispatch('notesImported', result.data);
    } catch (error) {
      dataError = error?.message || $localizedText.cloud.settings.importFailed;
    } finally {
      importBusy = false;
    }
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
    } catch (err) {
      inviteError = cloudErrorText(err, $localizedText) || $localizedText.cloud.settings.inviteError;
    } finally {
      inviteBusy = false;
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
    mcpStatus = 'loading';
    mcpError = '';
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') {
        mcpStatus = 'error';
        return;
      }
      const data = await runtime.adapter.cloudGet('/api/cloud/mcp');
      mcp = {
        enabled: Boolean(data?.enabled),
        hasToken: Boolean(data?.hasToken),
        tokenPrefix: data?.tokenPrefix ?? null,
        url: data?.url ?? '',
        updatedAt: data?.updatedAt ?? null,
      };
      mcpStatus = 'ready';
    } catch {
      mcpStatus = 'error';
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

  async function switchDesktopToLocal() {
    if (!desktopBridge || desktopBusy) return;
    desktopBusy = true;
    desktopError = '';
    try {
      await desktopBridge.switchToLocal();
    } finally {
      desktopBusy = false;
    }
  }

  onMount(async () => {
    void loadMcp();
    if (desktopBridge) {
      try {
        const cfg = await desktopBridge.getConfig();
        desktopCloudUrl = cfg?.cloudUrl || cfg?.defaultCloudUrl || window.location.origin;
      } catch {
        desktopCloudUrl = window.location.origin;
      }
    }
  });

  onDestroy(() => {
    if (activeRaf) cancelAnimationFrame(activeRaf);
    clearTimeout(mcpCopyTimer);
  });
</script>

<div class="safe-bottom-scroll h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8" bind:this={scroller} on:scroll={scheduleUpdateActive} data-testid="cloud-settings">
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
          <SelectField
            id="cloud-pref-locale"
            label={$localizedText.settings.interfaceLanguage}
            options={localeSelectOptions}
            value={$locale}
            on:change={onLocaleChange}
            data-testid="cloud-pref-locale"
            class="sm:max-w-xs"
          />

          <div class="space-y-2">
            <span class="block text-xs uppercase tracking-[0.12em] text-ink-soft">{$localizedText.settings.themeMode}</span>
            <SegmentedControl
              label={$localizedText.settings.themeMode}
              full
              options={themeModeChoices}
              value={$themeMode}
              on:change={onThemeModeChange}
            />
          </div>

          <div class="space-y-2">
            <span class="block text-xs uppercase tracking-[0.12em] text-ink-soft">{$localizedText.settings.colorTheme}</span>
            <div class="grid grid-cols-3 gap-2 sm:gap-3 xl:grid-cols-6">
              {#each Object.entries(themes) as [key, t]}
                <Card
                  as="button"
                  type="button"
                  interactive
                  selected={$activeTheme === key}
                  padding="none"
                  aria-pressed={$activeTheme === key}
                  data-testid={`cloud-pref-theme-${key}`}
                  class="p-1.5 text-left"
                  on:click={() => selectTheme(key)}
                >
                  <span class="flex h-12 overflow-hidden rounded-ui" aria-hidden="true">
                    {#each [t.light, t.dark] as palette}
                      <span class="flex flex-1 items-end justify-between gap-1 px-2 pb-1.5" style="background: {palette['--bg-primary']}; color: {palette['--text-primary']};">
                        <span class="text-sm font-bold leading-none">Aa</span>
                        <span class="mb-0.5 h-1 w-3 rounded-ui" style="background: {palette['--yellow'] || palette['--orange'] || palette['--text-secondary']};"></span>
                      </span>
                    {/each}
                  </span>
                  <span class="mt-1.5 block truncate px-0.5 text-xs {$activeTheme === key ? 'font-bold text-ink' : 'text-ink-soft'}">{t.name}</span>
                </Card>
              {/each}
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button variant="secondary" size="sm" on:click={applyWritingPreset}>{$localizedText.settings.presetWriting}</Button>
            <p class="max-w-lg text-xs leading-relaxed text-ink-faint">{$localizedText.settings.presetWritingHint}</p>
          </div>

          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6">
            <SelectField
              id="cloud-pref-font"
              label={$localizedText.settings.font}
              options={fontSelectOptions}
              value={$fontFamily}
              on:change={bindPrefSelect(fontFamily, 'fontFamily')}
            />
            <SelectField
              id="cloud-pref-size"
              label={$localizedText.settings.size}
              hint={$localizedText.settings.sizeHint}
              options={fontSizeSelectOptions}
              value={$fontSize}
              on:change={bindPrefSelect(fontSize, 'fontSize')}
            />
            <SelectField
              id="cloud-pref-editor-size"
              label={$localizedText.settings.fontSize}
              hint={$localizedText.settings.fontSizeHint}
              options={editorFontSizeSelectOptions}
              value={$editorFontSize}
              on:change={bindPrefSelect(editorFontSize, 'editorFontSize')}
            />
            <SelectField
              id="cloud-pref-tabs"
              label={$localizedText.settings.tabsToSpaces}
              options={tabsSelectOptions}
              value={$tabsToSpaces}
              on:change={bindPrefSelect(tabsToSpaces, 'tabsToSpaces')}
            />
            <SelectField
              id="cloud-pref-note-mode"
              label={$localizedText.settings.noteMode}
              options={noteModeSelectOptions}
              value={$noteMode}
              on:change={bindPrefSelect(noteMode, 'noteMode')}
            />
            <SelectField
              id="cloud-pref-content-width"
              label={$localizedText.richEditor.contentWidth}
              options={contentWidthSelectOptions}
              value={$contentWidth}
              on:change={bindPrefSelect(contentWidth, 'contentWidth')}
            />
            <SelectField
              id="cloud-pref-line-height"
              label={$localizedText.richEditor.lineHeight}
              options={lineHeightSelectOptions}
              value={$lineHeight}
              on:change={bindPrefSelect(lineHeight, 'lineHeight')}
            />
          </div>
        </section>

        <section id="cloud-settings-data" class="scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] lg:scroll-mt-6" data-testid="cloud-settings-data">
          <Card padding="lg" class="space-y-4">
            <div class="space-y-1">
              <h2 class="text-sm font-bold text-ink">{$localizedText.cloud.settings.sections.data}</h2>
              <p class="text-xs leading-relaxed text-ink-soft">{$localizedText.cloud.settings.dataHint}</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" disabled={exportBusy} loading={exportBusy} on:click={handleExport} data-testid="cloud-export-zip">
                {$localizedText.cloud.settings.exportArchive}
              </Button>
              <Button variant="secondary" size="sm" disabled={previewBusy || importBusy} loading={previewBusy} on:click={() => importInput?.click()} data-testid="cloud-import-zip-trigger">
                {$localizedText.cloud.settings.importArchive}
              </Button>
              <input
                bind:this={importInput}
                type="file"
                accept=".zip,application/zip,application/x-zip-compressed"
                class="hidden"
                data-testid="cloud-import-zip-input"
                on:change={handleFileSelected}
              />
            </div>

            {#if importPreview}
              <div class="space-y-3 rounded-ui border border-line bg-canvas p-4" data-testid="cloud-import-preview">
                <h3 class="text-xs font-bold text-ink">{$localizedText.cloud.settings.importPreviewTitle}</h3>
                <p class="text-xs text-ink-soft">
                  {$localizedText.cloud.settings.importPreviewSummary(
                    importPreview.notesCount ?? 0,
                    importPreview.attachmentsCount ?? 0,
                    Array.isArray(importPreview.collisions) ? importPreview.collisions.length : Number(importPreview.collisions ?? 0),
                  )}
                </p>
                <div class="flex flex-wrap gap-2">
                  <Button variant="primary" size="sm" disabled={importBusy} loading={importBusy} on:click={confirmImport} data-testid="cloud-import-confirm">
                    {$localizedText.cloud.settings.importPreviewConfirm}
                  </Button>
                  <Button variant="quiet" size="sm" disabled={importBusy} on:click={cancelImport} data-testid="cloud-import-cancel">
                    {$localizedText.cloud.settings.importPreviewCancel}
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
          <Card padding="lg" class="space-y-4">
            <div class="space-y-1">
              <h2 class="text-sm font-bold text-ink">{$localizedText.cloud.mcp.title}</h2>
              <p class="text-xs text-ink-soft">{$localizedText.cloud.mcp.hint}</p>
            </div>
            <div role="note" class="flex gap-3 rounded-ui border border-line bg-surface px-4 py-3">
              <ShieldAlert size="20" strokeWidth="1.7" class="mt-0.5 shrink-0 text-ink" aria-hidden="true" />
              <p class="text-xs leading-relaxed text-ink">{$localizedText.cloud.mcp.security}</p>
            </div>

            {#if mcpStatus === 'error'}
              <Notice tone="danger">{$localizedText.cloud.mcp.loadFailed}</Notice>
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

              {#if mcp.hasToken || mcp.enabled}
                <div class="space-y-3" data-testid="cloud-mcp-connection">
                  <div class="space-y-1">
                    <div class="text-xs text-ink-soft">{$localizedText.cloud.mcp.endpoint}</div>
                    <div class="flex gap-2">
                      <FieldControl type="text" readonly value={mcp.url} aria-label={$localizedText.cloud.mcp.endpoint} class="font-mono text-xs" />
                      <Button variant="text" size="md" class="shrink-0" on:click={() => copyMcp(mcp.url, 'url')}>
                        {mcpCopied === 'url' ? $localizedText.cloud.mcp.copied : $localizedText.cloud.mcp.copy}
                      </Button>
                    </div>
                  </div>

                  <div class="space-y-1">
                    <div class="text-xs text-ink-soft">{$localizedText.cloud.mcp.token}</div>
                    {#if mcpIssuedToken}
                      <div class="flex gap-2">
                        <FieldControl
                          type="text"
                          readonly
                          value={mcpIssuedToken}
                          aria-label={$localizedText.cloud.mcp.token}
                          data-testid="cloud-mcp-token-value"
                          class="font-mono text-xs"
                        />
                        <Button variant="text" size="md" class="shrink-0" on:click={() => copyMcp(mcpIssuedToken, 'token')}>
                          {mcpCopied === 'token' ? $localizedText.cloud.mcp.copied : $localizedText.cloud.mcp.copy}
                        </Button>
                      </div>
                      <p class="text-xs text-ink-faint">{$localizedText.cloud.mcp.tokenHintOnce}</p>
                    {:else}
                      <FieldControl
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

                  <div class="space-y-1">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-xs text-ink-soft">{$localizedText.cloud.mcp.snippetLabel}</span>
                      <Button variant="text" size="sm" on:click={() => copyMcp(mcpSnippet, 'snippet')}>
                        {mcpCopied === 'snippet' ? $localizedText.cloud.mcp.copied : $localizedText.cloud.mcp.copy}
                      </Button>
                    </div>
                    <pre class="overflow-x-auto rounded-ui border border-line bg-surface p-3 font-mono text-xs text-ink-soft">{mcpSnippet}</pre>
                  </div>

                  <Button variant="secondary" size="sm" disabled={mcpBusy} data-testid="cloud-mcp-renew" on:click={() => { confirmingMcpRenew = true; }}>
                    {$localizedText.cloud.mcp.renew}
                  </Button>
                </div>
              {/if}

              {#if mcpError}
                <Notice tone="danger">{mcpError}</Notice>
              {/if}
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
          </Card>
        </section>

        <section id="cloud-settings-account" class="scroll-mt-[calc(var(--settings-nav-h,6rem)+1rem)] lg:scroll-mt-6" data-testid="cloud-settings-account">
          <Card padding="lg" class="space-y-4">
            <h2 class="text-sm font-bold text-ink">{$localizedText.cloud.settings.sections.account}</h2>
            {#if user}
              <div class="flex items-center gap-3">
                <Avatar name={user.email} size="md" />
                <div class="min-w-0 space-y-1">
                  <p class="truncate text-sm font-bold text-ink" data-testid="cloud-account-email">{user.email}</p>
                  <span data-testid="cloud-account-role">
                    <Badge tone={isOwner ? 'accent' : 'neutral'} dot={isOwner}>{roleLabel}</Badge>
                  </span>
                </div>
              </div>
            {/if}

            {#if isOwner}
              <Separator />
              <form class="space-y-3" on:submit|preventDefault={handleInvite} data-testid="cloud-invite-form">
                <p class="text-xs text-ink-soft">{$localizedText.cloud.settings.inviteHint}</p>
                <div class="flex flex-wrap items-end gap-2">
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
                  <Button variant="secondary" size="sm" type="submit" disabled={inviteBusy || !inviteEmail.trim()} loading={inviteBusy} data-testid="cloud-invite-submit">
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
            {/if}

            <Separator />
            <div>
              <Button variant="secondary" size="sm" disabled={logoutBusy} loading={logoutBusy} on:click={handleLogout} data-testid="cloud-settings-logout">
                {$localizedText.cloud.logout}
              </Button>
              {#if logoutError}
                <div class="mt-2">
                  <Notice tone="danger">{logoutError}</Notice>
                </div>
              {/if}
            </div>

            {#if desktopBridge}
              <Separator />
              <div class="space-y-3" data-testid="cloud-desktop-section">
                <div class="space-y-1">
                  <h3 class="text-xs font-bold uppercase tracking-[0.2em] text-ink-soft">{$localizedText.cloud.desktop.title}</h3>
                  <p class="text-xs text-ink-soft">{$localizedText.cloud.desktop.hint}</p>
                </div>
                <form class="flex flex-wrap items-end gap-2" on:submit|preventDefault={connectDesktopCloud}>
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
                  <Button variant="secondary" size="sm" type="submit" disabled={desktopBusy} loading={desktopBusy}>
                    {$localizedText.cloud.desktop.connect}
                  </Button>
                </form>
                {#if desktopError}
                  <Notice tone="danger">{desktopError}</Notice>
                {/if}
                <div>
                  <Button variant="quiet" size="sm" type="button" disabled={desktopBusy} data-testid="cloud-desktop-switch-local" on:click={switchDesktopToLocal}>
                    {$localizedText.cloud.desktop.switchToLocal}
                  </Button>
                </div>
              </div>
            {/if}
          </Card>
        </section>
      </div>
    </div>
  </div>
</div>
