<script>
  import { createEventDispatcher } from 'svelte';
  import {
    Avatar,
    Badge,
    Button,
    Card,
    Notice,
    SegmentedControl,
    SelectField,
    Separator,
    TextField,
  } from '@monos/ui';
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

  $: navItems = [
    { id: 'cloud-settings-appearance', label: $localizedText.cloud.settings.sections.appearance },
    { id: 'cloud-settings-data', label: $localizedText.cloud.settings.sections.data },
    { id: 'cloud-settings-account', label: $localizedText.cloud.settings.sections.account },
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
    { value: 'source', label: $localizedText.settings.noteModeSource },
  ];

  $: user = $cloudSession.user;
  $: isOwner = user?.role === 'owner';
  $: roleLabel = isOwner ? $localizedText.cloud.settings.roleOwner : $localizedText.cloud.settings.roleMember;

  function goToSection(event) {
    const id = event.detail;
    activeSection = id;
    const node = document.getElementById(id);
    node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
</script>

<div class="h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8" data-testid="cloud-settings">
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
          class="space-y-6 scroll-mt-8"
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
            <div class="grid grid-cols-3 gap-2 sm:gap-3 lg:grid-cols-6">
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

        <section id="cloud-settings-data" class="scroll-mt-8" data-testid="cloud-settings-data">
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

        <section id="cloud-settings-account" class="scroll-mt-8" data-testid="cloud-settings-account">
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
          </Card>
        </section>
      </div>
    </div>
  </div>
</div>
