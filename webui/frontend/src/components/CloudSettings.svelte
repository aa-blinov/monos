<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, Card, FieldControl, SegmentedControl } from '@monos/ui';
  import { themes } from '../lib/themes.js';
  import {
    fontOptions,
    fontSizeOptions,
    editorFontSizeOptions,
    lineHeightOptions,
    contentWidthOptions,
  } from '../lib/fonts.js';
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

  $: themeOptions = Object.entries(themes).map(([value, entry]) => ({ value, label: entry.name || value }));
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

  function onThemeChange(event) {
    const next = event?.detail?.currentTarget?.value ?? event?.detail?.target?.value ?? event?.target?.value;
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
    const next = event?.detail?.currentTarget?.value ?? event?.detail?.target?.value ?? event?.target?.value;
    if (isSupportedLocale(next)) locale.set(next);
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
</script>

<section class="h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8" data-testid="cloud-settings">
  <div class="mx-auto max-w-3xl space-y-6">
    <h1 class="font-serif text-3xl tracking-tight text-[var(--text-primary)]">{$localizedText.cloud.settings.title}</h1>

    <Card class="space-y-4 p-6" data-testid="cloud-settings-appearance">
      <h2 class="text-sm font-semibold text-[var(--text-primary)]">{$localizedText.cloud.settings.sections.appearance}</h2>
      <div class="space-y-3">
        <div class="space-y-1.5">
          <span class="block text-xs text-[var(--text-secondary)]">{$localizedText.settings.themeMode}</span>
          <SegmentedControl
            options={themeModeChoices}
            value={$themeMode}
            on:change={onThemeModeChange}
          />
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div class="min-w-0">
            <label for="cloud-pref-theme" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.theme}</label>
            <FieldControl as="select" id="cloud-pref-theme" options={themeOptions} value={$activeTheme} on:change={onThemeChange} data-testid="cloud-pref-theme" />
          </div>
          <div class="min-w-0">
            <label for="cloud-pref-locale" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.interfaceLanguage}</label>
            <FieldControl as="select" id="cloud-pref-locale" options={localeSelectOptions} value={$locale} on:change={onLocaleChange} data-testid="cloud-pref-locale" />
          </div>
          <div class="min-w-0">
            <label for="cloud-pref-font" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.font}</label>
            <FieldControl as="select" id="cloud-pref-font" options={fontSelectOptions} bind:value={$fontFamily} />
          </div>
          <div class="min-w-0">
            <label for="cloud-pref-size" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.size}</label>
            <FieldControl as="select" id="cloud-pref-size" options={fontSizeSelectOptions} bind:value={$fontSize} />
          </div>
          <div class="min-w-0">
            <label for="cloud-pref-editor-size" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.fontSize}</label>
            <FieldControl as="select" id="cloud-pref-editor-size" options={editorFontSizeSelectOptions} bind:value={$editorFontSize} />
          </div>
          <div class="min-w-0">
            <label for="cloud-pref-line-height" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.richEditor.lineHeight}</label>
            <FieldControl as="select" id="cloud-pref-line-height" options={lineHeightSelectOptions} bind:value={$lineHeight} />
          </div>
          <div class="min-w-0">
            <label for="cloud-pref-content-width" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.richEditor.contentWidth}</label>
            <FieldControl as="select" id="cloud-pref-content-width" options={contentWidthSelectOptions} bind:value={$contentWidth} />
          </div>
          <div class="min-w-0">
            <label for="cloud-pref-tabs" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.tabsToSpaces}</label>
            <FieldControl as="select" id="cloud-pref-tabs" options={tabsSelectOptions} bind:value={$tabsToSpaces} />
          </div>
          <div class="min-w-0">
            <label for="cloud-pref-note-mode" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.settings.noteMode}</label>
            <FieldControl as="select" id="cloud-pref-note-mode" options={noteModeSelectOptions} bind:value={$noteMode} />
          </div>
        </div>
      </div>
    </Card>

    <Card class="space-y-4 p-6" data-testid="cloud-settings-data">
      <div class="space-y-1">
        <h2 class="text-sm font-semibold text-[var(--text-primary)]">{$localizedText.cloud.settings.sections.data}</h2>
        <p class="text-xs leading-relaxed text-[var(--text-secondary)]">{$localizedText.cloud.settings.dataHint}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" disabled={exportBusy} on:click={handleExport} data-testid="cloud-export-zip">
          {$localizedText.cloud.settings.exportArchive}
        </Button>
        <Button variant="secondary" size="sm" disabled={previewBusy || importBusy} on:click={() => importInput?.click()} data-testid="cloud-import-zip-trigger">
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
        <div class="space-y-3 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4" data-testid="cloud-import-preview">
          <h3 class="text-xs font-semibold text-[var(--text-primary)]">{$localizedText.cloud.settings.importPreviewTitle}</h3>
          <p class="text-xs text-[var(--text-secondary)]">
            {$localizedText.cloud.settings.importPreviewSummary(
              importPreview.notesCount ?? 0,
              importPreview.attachmentsCount ?? 0,
              Array.isArray(importPreview.collisions) ? importPreview.collisions.length : Number(importPreview.collisions ?? 0),
            )}
          </p>
          <div class="flex flex-wrap gap-2">
            <Button variant="primary" size="sm" disabled={importBusy} on:click={confirmImport} data-testid="cloud-import-confirm">
              {$localizedText.cloud.settings.importPreviewConfirm}
            </Button>
            <Button variant="text" size="sm" disabled={importBusy} on:click={cancelImport} data-testid="cloud-import-cancel">
              {$localizedText.cloud.settings.importPreviewCancel}
            </Button>
          </div>
        </div>
      {/if}

      {#if dataStatus}
        <p class="text-xs text-[var(--text-secondary)]" role="status" data-testid="cloud-data-status">{dataStatus}</p>
      {/if}
      {#if dataError}
        <p class="text-xs text-[var(--red-text)]" role="alert" data-testid="cloud-data-error">{dataError}</p>
      {/if}
    </Card>

    <Card class="space-y-4 p-6" data-testid="cloud-settings-account">
      <h2 class="text-sm font-semibold text-[var(--text-primary)]">{$localizedText.cloud.settings.sections.account}</h2>
      {#if user}
        <div class="space-y-1 text-xs text-[var(--text-secondary)]">
          <p>{$localizedText.cloud.settings.accountEmail}: <span class="font-medium text-[var(--text-primary)]" data-testid="cloud-account-email">{user.email}</span></p>
          <p>{$localizedText.cloud.settings.accountRole}: <span class="font-medium text-[var(--text-primary)]" data-testid="cloud-account-role">{roleLabel}</span></p>
        </div>
      {/if}

      {#if isOwner}
        <form class="space-y-2 border-t border-[var(--border-subtle)] pt-4" on:submit|preventDefault={handleInvite} data-testid="cloud-invite-form">
          <p class="text-xs text-[var(--text-secondary)]">{$localizedText.cloud.settings.inviteHint}</p>
          <div class="flex flex-wrap items-end gap-2">
            <div class="min-w-[220px] flex-1">
              <label for="cloud-invite-email" class="mb-1.5 block text-xs text-[var(--text-secondary)]">{$localizedText.cloud.inviteEmailLabel}</label>
              <FieldControl
                id="cloud-invite-email"
                type="email"
                bind:value={inviteEmail}
                disabled={inviteBusy}
                data-testid="cloud-invite-email"
              />
            </div>
            <Button variant="secondary" size="sm" type="submit" disabled={inviteBusy || !inviteEmail.trim()} data-testid="cloud-invite-submit">
              {$localizedText.cloud.inviteSend}
            </Button>
          </div>
          {#if inviteStatus}
            <p class="text-xs text-[var(--text-secondary)]" role="status" data-testid="cloud-invite-status">{inviteStatus}</p>
          {/if}
          {#if inviteError}
            <p class="text-xs text-[var(--red-text)]" role="alert" data-testid="cloud-invite-error">{inviteError}</p>
          {/if}
        </form>
      {/if}

      <div class="border-t border-[var(--border-subtle)] pt-4">
        <Button variant="secondary" size="sm" disabled={logoutBusy} on:click={handleLogout} data-testid="cloud-settings-logout">
          {$localizedText.cloud.logout}
        </Button>
        {#if logoutError}
          <p class="mt-2 text-xs text-[var(--red-text)]" role="alert">{logoutError}</p>
        {/if}
      </div>
    </Card>
  </div>
</section>
