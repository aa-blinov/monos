<script>
  import { onMount, tick } from 'svelte';
  import { displayFolderName, locale, localizedText } from '../lib/strings.js';
  import { interfaceDateTime } from '../lib/date-format.js';
  import { ALargeSmall, ArrowLeft, CalendarDays, CheckSquare, ChevronDown, ChevronRight, ChevronUp, Columns2, Folder, Globe, Link2, Maximize2, Menu, MessageSquare, Mic, MoreHorizontal, PanelLeft, PanelRightClose, PanelRightOpen, Pin, Plus, SlidersHorizontal, Square, Tag } from 'lucide-svelte';
  import { Button, FieldControl, IconButton, Menu as DropdownMenu } from '@monos/ui';
  import { sidebarOpen, toggleSidebar } from '../lib/sidebar.js';
  import { shortcutLabel } from '../lib/shortcut-label.js';
  import { cloudSession } from '../lib/cloud/session.js';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import CloudSessionBar from './CloudSessionBar.svelte';
  import CollabPresenceBar from './CollabPresenceBar.svelte';
  import DictationBar from './DictationBar.svelte';

  const isCloud = true;

  export let editedTitle = '';
  export let currentFile = null;
  export let fileInfo = null;
  export let wordCharStats = '';
  /** { connected, lastSync } of the repository; the line shows when it last synced and whether this note waits. */
  export let syncInfo = null;
  export let taskProgress = null;
  export let outlineOpen = false;
  export let onToggleOutline = () => {};
  // The file itself, as text: it lived only in the ⋯ menu, and the person who wants to see the Markdown never
  // looked there.
  export let onToggleSource = () => {};
  export let sourceMode = false;
  export let sourceAvailable = false;
  export let splitMode = false;
  export let onToggleSplit = () => {};
  export let collabPeers = [];
  export let collabStatus = '';
  export let showCommentsButton = false;
  export let commentsOpen = false;
  export let commentsCount = 0;
  export let onToggleComments = () => {};
  export let sourceUrl = '';
  $: safeSourceHost = (() => {
    try {
      const u = new URL(String(sourceUrl || ''));
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : '';
    } catch {
      return '';
    }
  })();
  /** False while the note is in a sync conflict: there is no outline to show then. */
  export let outlineAvailable = true;
  /** The note is in a sync conflict: renaming it would move a file git is still merging. */
  export let titleLocked = false;
  export let onBack = () => {};
  /** The text below is scrolled: the title rides in the top row and the rest folds away. */
  export let compact = false;
  export let foldHeight = 0;
  export let onExpandHeader = null;
  export let focusMode = false;
  export let onExitFocus = () => {};
  /** The way into text mode, beside it: the mode is worth nothing when only the menu knows it exists. */
  export let onEnterFocus = () => {};
  export let onOpenSettings = () => {};
  export let onOpenInbox = () => {};
  export let showCloudAccount = true;
  // Cloud-only clean editor props: formatting toolbar toggle, clickable folder breadcrumb, inline
  // property chips, quiet save line, and top-right «…» menu with downward panels.
  export let formatToolbarOpen = false;
  export let onToggleFormatToolbar = () => {};
  export let showFormatToolbarToggle = false;
  export let dictationAvailable = false;
  export let dictationActive = false;
  export let dictationState = null;
  export let onToggleDictation = () => {};
  export let onStopDictation = () => {};
  export let onCancelDictation = () => {};
  export let onRetryDictation = () => {};
  export let onChangeDictationLang = () => {};
  $: dictationRunning = Boolean(dictationState && dictationState.status !== 'idle');
  export let folderAvailable = false;
  export let folderLabel = '';
  export let tags = [];
  export let tagsLabel = '';
  export let dueLabel = '';
  export let dueText = '';
  export let dueStatus = 'none';
  export let relatedCount = 0;
  export let pinnedNow = false;
  export let onTogglePin = () => {};
  export let saveLine = '';
  export let saveFailed = false;
  export let saveError = false;
  export let onRetrySave = () => {};
  export let openPanel = null;
  export let togglePanel = () => {};
  export let menuItems = [];
  export let moreOpen = false;
  export let onMenuPick = () => {};
  export let loading = false;
  export let mobileBottomActions = false;
  export let inConflict = false;
  export let triggers = {};
  export let customProperties = [];
  export let propertiesAvailable = false;
  $: visibleTags = Array.isArray(tags) ? tags.slice(0, 4) : [];
  $: extraTagCount = Array.isArray(tags) && tags.length > 4 ? tags.length - 4 : 0;

  let propsCollapsed = false;
  let splitPropsOpen = false;
  let lastPropsPath = '';
  const isPhoneViewport = () => (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(max-width: 639px)').matches
  );
  $: if ((currentFile?.path || '') !== lastPropsPath) {
    lastPropsPath = currentFile?.path || '';
    propsCollapsed = isPhoneViewport();
    splitPropsOpen = false;
  }
  $: if (openPanel === 'properties' || openPanel === 'tags' || openPanel === 'due' || openPanel === 'related') {
    propsCollapsed = false;
    splitPropsOpen = true;
  }
  const SYSTEM_PROP_KEYS = new Set(['tags', 'title', 'pinned', 'due', 'monos-favorite', 'color', 'source', 'source_url']);
  $: extraProps = (Array.isArray(customProperties) ? customProperties : [])
    .filter((p) => p?.key && !SYSTEM_PROP_KEYS.has(String(p.key).toLowerCase()));
  const isStatusPropKey = (key) => {
    const normalized = String(key || '').trim().toLowerCase();
    return normalized === 'статус' || normalized === 'status';
  };
  $: statusProps = extraProps.filter((p) => isStatusPropKey(p.key));
  $: otherExtraProps = extraProps.filter((p) => !isStatusPropKey(p.key));
  $: hasTasks = Boolean(taskProgress && taskProgress.total > 0);
  $: filledPropCount = (visibleTags.length > 0 ? 1 : 0)
    + (dueText ? 1 : 0)
    + (hasTasks ? 1 : 0)
    + (safeSourceHost ? 1 : 0)
    + extraProps.length;
  $: saveLineTooltip = isCloud && fileInfo
    ? [`${$localizedText.editorHeader.modified} ${formatDateTime(fileInfo.modified)}`, wordCharStats].filter(Boolean).join(', ')
    : undefined;
  let titleFocused = false;
  let titleInput = null;
  let titleWrap = null;
  $: if (titleInput) {
    titleInput.oninput = (event) => {
      const target = event?.currentTarget || titleInput;
      if (target && /[\r\n]/.test(target.value)) {
        const cleaned = target.value.replace(/\r?\n/g, ' ');
        target.value = cleaned;
        editedTitle = cleaned;
      }
      onTitleInput();
    };
    titleInput.onfocus = () => { if (!titleLocked) titleFocused = true; };
    titleInput.onblur = () => { titleFocused = false; onCommitTitle(); };
    titleInput.onkeydown = titleKeydown;
  }
  $: if (titleLocked && titleFocused) titleFocused = false;
  let foldContentHeight = 0;
  $: folded = compact && !titleFocused && !openPanel;
  $: if (!folded && foldContentHeight > 0) foldHeight = foldContentHeight;
  let foldAnimating = false;
  let prevFolded = false;
  let foldTimer = null;
  $: if (folded !== prevFolded) {
    prevFolded = folded;
    foldAnimating = true;
    if (foldTimer) clearTimeout(foldTimer);
    foldTimer = setTimeout(() => { foldAnimating = false; foldTimer = null; }, 360);
  }
  onMount(() => {
    return () => {
      if (foldTimer) clearTimeout(foldTimer);
    };
  });
  export let onTitleInput = () => {};
  export let onCommitTitle = () => {};
  export let onFinishTitle = () => {};

  function titleKeydown(event) {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    event.currentTarget.blur();
    onFinishTitle();
  }

  $: sidebarToggleLabel = $sidebarOpen ? $localizedText.header.closeSidebar : $localizedText.header.openSidebar;
  const navButtonClass = isCloud
    ? 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] lg:h-8 lg:w-8'
    : 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] lg:h-10 lg:w-10';
  const topIconClass = isCloud ? 'h-5 w-5 lg:h-4 lg:w-4' : 'h-5 w-5';

  $: syncStatus = null;
  const formatDateTime = (value) => interfaceDateTime(value, $locale);

  $: breadcrumbParts = currentFile?.path
    ? currentFile.path
      .replace(/^notes\//, '')
      .split('/')
      .slice(0, -1)
      .map((name, index, parts) => ({
        name: index === 0 ? displayFolderName(name, $localizedText) : name,
        path: `notes/${parts.slice(0, index + 1).join('/')}`,
      }))
    : [];
</script>

<!-- The note's own header is the only bar above it: back, the sidebar and the trash share a row with the
     folder path, so the text starts high and the note's colour covers one block, not two. -->
<header class="header-root relative isolate z-[35] border-b px-4 lg:px-12 short:pb-0 {(splitMode && !splitPropsOpen) ? 'border-transparent pb-0' : folded ? 'border-[color-mix(in_srgb,var(--border-subtle)_70%,transparent)] pb-0' : 'border-transparent pb-1.5 sm:pb-2 lg:pb-3'}">
  <!-- The note's colour, set by the editor: the same tint and glow its card has on the board. `!mt-0`: the
       header's vertical spacing must not push these layers down from its top edge. The tint wrapper keeps
       overflow-hidden so downward dropdown panels can escape the header bounds. -->
  <div class="pointer-events-none absolute inset-0 -z-10 !mt-0 overflow-hidden" aria-hidden="true">
    <span class="absolute inset-0 bg-[var(--note-header-tint,transparent)]"></span>
    <!-- A radial gradient rather than a blurred circle: in a short, wide header a blurred circle is cut by the
         edges and shows a band; the gradient fades out on its own. -->
    <span class="absolute inset-0" style="background: radial-gradient(ellipse 45% 160% at 100% 0%, var(--note-header-glow, transparent), transparent 70%);"></span>
  </div>
  <!-- The bar row matches the app header: 56px tall, its icons 16px from the edges, wherever the text column sits. -->
  <div
    class="window-drag-bar window-top-row window-editor-bar !mt-0 flex min-h-14 min-w-0 items-center gap-0.5 sm:gap-1 short:min-h-11"
    data-sidebar-open={$sidebarOpen ? 'true' : 'false'}
  >
    <IconButton bare on:click={onBack} class={navButtonClass} label={$localizedText.header.back}>
      <ArrowLeft class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
    </IconButton>
    <IconButton bare on:click={toggleSidebar} class={navButtonClass} label={sidebarToggleLabel}>
      <!-- Three lines in Local; PanelLeft on Cloud desktop matches Linear's sidebar toggle. -->
      {#if isCloud}
        <PanelLeft class="hidden h-4 w-4 lg:block" strokeWidth="1.7" aria-hidden="true" />
        <Menu class="h-5 w-5 lg:hidden" strokeWidth="1.7" aria-hidden="true" />
      {:else}
        <Menu class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
      {/if}
    </IconButton>
    {#if folded}
      {#if onExpandHeader}
        <button
          type="button"
          class="header-compact-title ml-1 min-w-0 flex-1 cursor-pointer truncate text-left font-serif text-sm font-medium tracking-tight text-[var(--text-primary)] sm:ml-2"
          data-testid="header-compact-title"
          on:click={() => onExpandHeader?.()}
        >{editedTitle}</button>
      {:else}
        <p class="header-compact-title ml-1 min-w-0 flex-1 truncate font-serif text-sm font-medium tracking-tight text-[var(--text-primary)] sm:ml-2" data-testid="header-compact-title">{editedTitle}</p>
      {/if}
    {:else if splitMode && isCloud && currentFile && !inConflict}
      <h1 class="sr-only">{editedTitle}</h1>
      {#if folderAvailable}
        <div class="relative ml-2 hidden shrink-0 items-center sm:flex" data-panel-anchor="category" inert={loading || undefined}>
          <button
            type="button"
            bind:this={triggers.category}
            data-testid="property-category-button"
            aria-haspopup="dialog"
            aria-expanded={openPanel === 'category'}
            aria-label={`${$localizedText.editor.propertyCategory}: ${folderLabel || $localizedText.editor.noFolder}`}
            on:click={() => togglePanel('category')}
            class="inline-flex h-8 max-w-[12rem] min-w-0 items-center gap-1 rounded-ui px-2 text-sm text-[var(--text-tertiary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {openPanel === 'category' ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : ''}"
          >
            <span class="truncate">{breadcrumbParts.length ? breadcrumbParts[breadcrumbParts.length - 1].name : (folderLabel || $localizedText.editor.noFolder)}</span>
            <ChevronDown size="14" strokeWidth="1.7" class="shrink-0 opacity-70" aria-hidden="true" />
          </button>
          {#if openPanel === 'category'}
            <slot name="category" />
          {/if}
        </div>
        <span class="hidden shrink-0 text-xs text-[var(--text-tertiary)] sm:inline" aria-hidden="true">/</span>
      {/if}
      <input
        type="text"
        bind:this={titleInput}
        bind:value={editedTitle}
        readonly={titleLocked || undefined}
        data-testid="split-header-title"
        aria-label={$localizedText.editorHeader.noteTitle}
        placeholder={$localizedText.editorHeader.noteTitle}
        class="ml-1 h-8 min-w-0 flex-1 rounded-ui !border-none bg-transparent px-1.5 font-serif font-note-heading text-base font-bold tracking-tight text-[var(--text-primary)] outline-none transition focus:bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)]"
      />
    {:else if isCloud && folderAvailable && currentFile && !inConflict}
      <div class="relative ml-1 flex min-w-0 flex-1 items-center sm:ml-2" data-panel-anchor="category" inert={loading || undefined}>
        <button
          type="button"
          bind:this={triggers.category}
          data-testid="property-category-button"
          aria-haspopup="dialog"
          aria-expanded={openPanel === 'category'}
          aria-label={`${$localizedText.editor.propertyCategory}: ${folderLabel || $localizedText.editor.noFolder}`}
          on:click={() => togglePanel('category')}
          class="inline-flex h-8 max-sm:min-h-10 max-w-full min-w-0 items-center gap-1.5 rounded-ui px-2 text-sm text-[var(--text-tertiary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {openPanel === 'category' ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : ''}"
        >
          {#if breadcrumbParts.length === 0}
            <Folder size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
            <span class="truncate">{folderLabel || $localizedText.editor.noFolder}</span>
          {:else}
            {#if breadcrumbParts.length > 1}
              <span class="sm:hidden" aria-hidden="true">…&nbsp;/</span>
            {/if}
            {#each breadcrumbParts as part, index}
              {#if index > 0}
                <span aria-hidden="true" class="max-sm:hidden">/</span>
              {/if}
              <span class="{index === breadcrumbParts.length - 1 ? 'max-w-full sm:max-w-[12rem]' : 'max-w-[12rem] max-sm:hidden'} truncate">{part.name}</span>
            {/each}
          {/if}
          <ChevronDown size="14" strokeWidth="1.7" class="shrink-0 opacity-70" aria-hidden="true" />
        </button>
        {#if openPanel === 'category'}
          <slot name="category" />
        {/if}
      </div>
    {:else}
      <div class="ml-1 flex min-w-0 flex-1 items-center gap-1 text-xs normal-case tracking-normal text-[var(--text-tertiary)] sm:ml-2">
        <!-- On a phone only the folder the note lies in stays: three parts cut at both ends ("BA… / DIGITAL NOMAD RESID…")
             said nothing, and a single "…" says that the path is longer. -->
        {#if breadcrumbParts.length > 1}
          <span class="sm:hidden" aria-hidden="true">…&nbsp;/</span>
        {/if}
        {#each breadcrumbParts as part, index}
          {#if index > 0}
            <span aria-hidden="true" class="max-sm:hidden">/</span>
          {/if}
          <span class="{index === breadcrumbParts.length - 1 ? 'max-w-full sm:max-w-[12rem]' : 'max-w-[12rem] max-sm:hidden'} truncate">{part.name}</span>
        {/each}
      </div>
    {/if}
    {#if isCloud && !focusMode && saveLine}
      <div class="hidden shrink-0 items-center gap-1.5 {dictationRunning ? 'xl:flex' : 'md:flex'}" data-testid="save-line" role="status" title={saveLineTooltip}>
        <span class="max-w-[14rem] truncate text-xs {saveError ? 'text-[var(--red-text)]' : 'text-[var(--text-tertiary)]'}">{saveLine}</span>
        {#if saveFailed}
          <Button variant="text" size="sm" class="shrink-0 font-normal normal-case" on:click={onRetrySave}>{$localizedText.editor.retry}</Button>
        {/if}
      </div>
    {/if}
    {#if focusMode}
      <Button variant="text" size="sm" data-testid="exit-focus" on:click={onExitFocus}>{$localizedText.editor.focusOff} <span class="normal-case text-[var(--text-tertiary)]">Esc</span></Button>
    {:else if !isCloud}
      <IconButton
        bare
        on:click={onEnterFocus}
        class={navButtonClass}
        label={$localizedText.editor.focusOn}
        tooltipText={$localizedText.editor.focusOnHint}
        data-testid="enter-focus"
      >
        <Maximize2 class="h-5 w-5" strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
    {/if}
    <!-- The right column is opened and closed from here: the note's actions sit at one end of one row,
         and the line under the title stays a sentence. -->
    {#if !isCloud && sourceAvailable && !focusMode}
      <Button
        variant="text"
        size="sm"
        data-testid="split-toggle"
        aria-pressed={splitMode}
        class="shrink-0 font-normal normal-case max-md:hidden {splitMode ? 'ui-selected' : ''}"
        on:click={onToggleSplit}
      >{$locale === 'ru' ? 'Разделить' : 'Split'}</Button>
      <Button
        variant="text"
        size="sm"
        data-testid="source-toggle"
        aria-pressed={sourceMode}
        class="shrink-0 font-normal normal-case max-sm:hidden {sourceMode ? 'ui-selected' : ''}"
        on:click={onToggleSource}
      >{sourceMode ? $localizedText.editor.richMode : $localizedText.editor.rawMode}</Button>
    {/if}
    {#if isCloud && splitMode && currentFile && !inConflict && !focusMode}
      <IconButton
        bare
        on:click={() => { splitPropsOpen = !splitPropsOpen; }}
        class="{navButtonClass} {splitPropsOpen ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
        label={$locale === 'ru' ? 'Свойства заметки' : 'Note properties'}
        aria-expanded={splitPropsOpen}
        data-testid="split-properties-toggle"
      >
        <SlidersHorizontal class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
    {/if}
    {#if isCloud && sourceAvailable && !focusMode && !mobileBottomActions}
      <IconButton
        bare
        on:click={onToggleSplit}
        class="max-md:hidden {navButtonClass} {splitMode ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
        label={`${$localizedText.editor.splitMode} (${shortcutLabel('Alt+S')})`}
        aria-pressed={splitMode}
        data-testid="split-toggle"
      >
        <Columns2 class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
    {/if}
    {#if isCloud && !focusMode && showFormatToolbarToggle && !mobileBottomActions}
      <IconButton
        bare
        on:click={onToggleFormatToolbar}
        class="{navButtonClass} {formatToolbarOpen ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
        label={`${$locale === 'ru' ? 'Панель форматирования' : 'Formatting toolbar'} (${shortcutLabel('Alt+T')})`}
        aria-pressed={formatToolbarOpen}
        data-testid="format-toolbar-toggle"
      >
        <ALargeSmall class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
    {/if}
    {#if isCloud && !focusMode && dictationAvailable && !mobileBottomActions}
      {#if dictationRunning}
        <DictationBar
          state={dictationState}
          onStop={onStopDictation}
          onCancel={onCancelDictation}
          onRetry={onRetryDictation}
          onChangeLang={onChangeDictationLang}
        />
      {:else}
        <span class="contents" role="presentation" on:mousedown|preventDefault>
          <IconButton
            bare
            on:click={onToggleDictation}
            class="{navButtonClass} {dictationActive ? 'bg-[color-mix(in_srgb,var(--red)_16%,transparent)] text-[var(--red-text)]' : ''}"
            label={`${dictationActive ? $localizedText.dictation.stop : $localizedText.dictation.start} (${shortcutLabel('Alt+M')})`}
            aria-pressed={dictationActive}
            data-testid="voice-dictation-button"
          >
            <Mic class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
          </IconButton>
        </span>
      {/if}
    {/if}
    {#if isCloud && !focusMode && (collabPeers.length > 0 || collabStatus === 'reconnecting' || collabStatus === 'disconnected')}
      <CollabPresenceBar peers={collabPeers} status={collabStatus} />
    {/if}
    {#if showCommentsButton && !focusMode && !mobileBottomActions}
      <IconButton
        bare
        on:click={onToggleComments}
        class="relative {navButtonClass} {commentsOpen ? 'text-[var(--text-primary)]' : ''}"
        label={`${$locale === 'ru' ? 'Комментарии' : 'Comments'} (${shortcutLabel('Alt+C')})`}
        data-testid="comments-toggle"
        aria-expanded={commentsOpen}
      >
        <MessageSquare class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
        {#if commentsCount > 0}
          <span class="absolute {isCloud ? 'right-0.5 top-0.5' : 'right-1 top-1'} inline-flex h-4 min-w-4 items-center justify-center rounded-ui px-1 bg-[var(--monos-cta)] text-[length:var(--text-whisper)] font-semibold text-[var(--monos-cta-ink)]">{commentsCount > 9 ? '9+' : commentsCount}</span>
        {/if}
      </IconButton>
    {/if}
    {#if outlineAvailable && !focusMode && !mobileBottomActions}
      <IconButton
        bare
        on:click={onToggleOutline}
        class={navButtonClass}
        label={`${$localizedText.editor.outline} (${shortcutLabel('Alt+O')})`}
        data-testid="outline-toggle"
        aria-expanded={outlineOpen}
      >
        {#if outlineOpen}
          <PanelRightClose class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
        {:else}
          <PanelRightOpen class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
        {/if}
      </IconButton>
    {/if}
    {#if isCloud && !focusMode && menuItems.length > 0 && !mobileBottomActions}
      <div class="relative" data-footer-more data-panel-anchor="lock" inert={loading || undefined}>
        <DropdownMenu
          bind:open={moreOpen}
          items={menuItems}
          label={$localizedText.editor.moreActions}
          placement="bottom"
          align="end"
          width="auto"
          menuTestid="editor-more-menu"
          on:select={(event) => onMenuPick(event.detail.value)}
        >
          <svelte:fragment slot="trigger" let:open let:toggle let:triggerProps>
            <IconButton
              bare
              {...triggerProps}
              type="button"
              data-testid="editor-more"
              class="{navButtonClass} {open ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
              label={$localizedText.editor.moreActions}
              on:click={toggle}
            >
              <MoreHorizontal class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
          </svelte:fragment>
        </DropdownMenu>
        {#if openPanel === 'lock'}
          <slot name="lock" />
        {/if}
        {#if openPanel === 'share'}
          <slot name="share" />
        {/if}
        {#if openPanel === 'export'}
          <slot name="export" />
        {/if}
        {#if openPanel === 'color'}
          <slot name="color" />
        {/if}
      </div>
    {/if}
    {#if isCloud && focusMode && dictationRunning}
      <DictationBar
        state={dictationState}
        onStop={onStopDictation}
        onCancel={onCancelDictation}
        onRetry={onRetryDictation}
        onChangeLang={onChangeDictationLang}
      />
    {/if}
    {#if isCloud && showCloudAccount && !focusMode && !mobileBottomActions && $cloudSession.user}
      <CloudSessionBar
        user={$cloudSession.user}
        verified={$cloudSession.status === 'verified'}
        on:openSettings={onOpenSettings}
        on:openInbox={onOpenInbox}
      />
    {/if}
  </div>
  {#if !splitMode || splitPropsOpen}
  <!-- The header does not follow the text width: it is a column of fixed width centred on the same axis as the text below (the Structure column's room is left out). -->
  <div
    class="header-fold-shell {folded ? 'grid-rows-[0fr]' : 'grid-rows-[1fr]'}"
    data-testid="header-fold-shell"
    data-folded={folded ? 'true' : 'false'}
    aria-hidden={folded || undefined}
    inert={folded || undefined}
    on:transitionend={(event) => {
      if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows') {
        foldAnimating = false;
        if (foldTimer) {
          clearTimeout(foldTimer);
          foldTimer = null;
        }
      }
    }}
  >
  <div class="min-h-0 {folded || foldAnimating ? 'overflow-hidden' : 'overflow-visible'}">
  <div bind:clientHeight={foldContentHeight} class="header-fold-content {splitMode ? 'ml-0 max-w-none pt-1 pb-2' : 'ml-[max(0px,calc((100%-var(--outline-inset,0px)-48rem)/2))] max-w-[min(48rem,calc(100%-var(--outline-inset,0px)))] pt-1 lg:pt-2'} flex w-full flex-col lg:flex-row lg:items-start justify-between gap-4 lg:gap-8">
    <div class="flex-1 min-w-0" bind:this={titleWrap}>
      {#if !splitMode}
      <!-- The note's title is the page's heading; the field below is how it is edited. -->
      <h1 class="sr-only">{editedTitle}</h1>
      <div class="flex items-start gap-2">
        <div class="grid flex-1 min-w-0">
          <span
            aria-hidden="true"
            class="col-start-1 row-start-1 invisible whitespace-pre-wrap break-words text-xl sm:text-3xl leading-snug font-serif font-note-heading font-bold tracking-tight py-0.5 sm:py-1.5 short:py-0.5 max-sm:min-h-10"
          >{editedTitle || $localizedText.editorHeader.noteTitle}{' '}</span>
          <FieldControl
            bare
            as="textarea"
            rows="1"
            bind:value={editedTitle}
            bind:inputEl={titleInput}
            readonly={titleLocked || undefined}
            tabindex={titleLocked ? -1 : undefined}
            inputmode={titleLocked ? 'none' : undefined}
            title={inConflict ? $localizedText.editor.conflictPropertiesLocked : undefined}
            aria-label={$localizedText.editorHeader.noteTitle}
            placeholder={$localizedText.editorHeader.noteTitle}
            class="col-start-1 row-start-1 block h-full min-w-0 resize-none overflow-hidden text-xl sm:text-3xl leading-snug font-serif font-note-heading font-bold tracking-tight bg-transparent outline-none w-full py-0.5 sm:py-1.5 short:py-0.5 !border-none max-sm:min-h-10 {titleLocked ? 'cursor-default' : ''}"
          />
        </div>
        {#if isCloud && pinnedNow && !inConflict && !focusMode}
          <IconButton
            bare
            type="button"
            data-testid="property-pin"
            pressed={pinnedNow}
            label={$localizedText.editor.pinUnpin}
            tooltipText={$localizedText.editor.pinUnpin}
            on:click={onTogglePin}
            class="mt-2 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui text-[var(--monos-cta)] transition hover:bg-[var(--bg-secondary)]"
          >
            <Pin size="14" strokeWidth="1.7" fill="currentColor" aria-hidden="true" />
          </IconButton>
        {/if}
      </div>
      {:else if isCloud && folderAvailable && currentFile && !inConflict}
        <div class="relative mb-1 flex items-center sm:hidden" data-panel-anchor="category" inert={loading || undefined}>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={openPanel === 'category'}
            aria-label={`${$localizedText.editor.propertyCategory}: ${folderLabel || $localizedText.editor.noFolder}`}
            on:click={() => togglePanel('category')}
            class="-ml-2 inline-flex h-7 max-w-full min-w-0 items-center gap-1 rounded-ui px-2 text-xs text-[var(--text-tertiary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]"
          >
            <Folder size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
            <span class="truncate">{breadcrumbParts.length ? breadcrumbParts[breadcrumbParts.length - 1].name : (folderLabel || $localizedText.editor.noFolder)}</span>
            <ChevronDown size="14" strokeWidth="1.7" class="shrink-0 opacity-70" aria-hidden="true" />
          </button>
          {#if openPanel === 'category'}
            <slot name="category" />
          {/if}
        </div>
      {/if}
      {#if fileInfo && !isCloud}
        <!-- One sentence: the parts follow each other separated by commas. As plain text the line wraps
             like a sentence, so a narrow column never scatters the parts over several rows. -->
        <!-- On a short screen (a phone turned sideways) the line is the first thing to give way: the text needs the room. -->
        <div class="mt-1.5 min-w-0 text-[length:var(--text-whisper)] lg:text-[length:var(--text-whisper-lg)] short:hidden" data-testid="note-meta">
          <!-- The date comes first and is always there; when the note was made is in the tooltip. -->
          <span class="meta-part inline text-[var(--text-tertiary)]" title="{$localizedText.editorHeader.created} {formatDateTime(fileInfo.created)}">
            {$localizedText.editorHeader.modified} {formatDateTime(fileInfo.modified)}
          </span>
          {#if syncStatus !== 'none'}
            <!-- The place of sync in the note: beside its own date, only when a repository is connected. -->
            <span
              class="meta-part inline tabular-nums {syncStatus === 'synced' ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-secondary)]'}"
              data-testid="note-sync"
              data-state={syncStatus}
              title={syncStatus === 'synced' ? undefined : $localizedText.editorHeader[`sync${syncStatus[0].toUpperCase()}${syncStatus.slice(1)}Hint`]}
            >
              {#if syncStatus === 'synced'}{syncInfo.lastSync ? $localizedText.editorHeader.syncedAt(formatDateTime(syncInfo.lastSync)) : $localizedText.editorHeader.synced}{:else}{$localizedText.editorHeader[`sync${syncStatus[0].toUpperCase()}${syncStatus.slice(1)}`]}{/if}
            </span>
          {/if}
          {#if wordCharStats}
            <span class="meta-part inline tabular-nums text-[var(--text-tertiary)]">{wordCharStats}</span>
          {/if}
          {#if safeSourceHost}
            <a
              href={sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="note-source-url"
              class="meta-part inline text-[var(--text-tertiary)] underline decoration-dotted underline-offset-2 hover:text-[var(--text-primary)]"
            >{safeSourceHost}</a>
          {/if}
          {#if taskProgress && taskProgress.total > 0}
            <span
              class="meta-part inline-flex items-center gap-2 text-[var(--text-tertiary)]"
              data-testid="task-progress"
              title={taskProgress.isComplete
                ? $localizedText.editorHeader.taskProgress.complete
                : $localizedText.editorHeader.taskProgress.percent(taskProgress.percent)}
            >
              <span
                class="h-1.5 w-16 overflow-hidden rounded-ui bg-[var(--bg-secondary)]"
                role="progressbar"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={taskProgress.percent}
              >
                <span
                  class="block h-full rounded-ui transition-[width] duration-300"
                  class:bg-[var(--green)]={taskProgress.isComplete}
                  class:bg-[var(--monos-cta)]={!taskProgress.isComplete}
                  style={`width: ${taskProgress.percent}%`}
                ></span>
              </span>
              <span class="tabular-nums">
                {$localizedText.editorHeader.taskProgress.label(taskProgress.done, taskProgress.total)}
              </span>
            </span>
          {/if}
        </div>
      {/if}
      {#if isCloud && currentFile && !inConflict && !focusMode}
        <div class="{splitMode ? 'mt-0' : 'mt-1.5 sm:mt-2'} short:hidden" data-testid="note-properties" inert={loading || undefined}>
          {#if !splitMode && propsCollapsed && (filledPropCount > 0 || isPhoneViewport())}
            <button
              type="button"
              data-testid="properties-collapse-toggle"
              aria-expanded="false"
              on:click={() => { propsCollapsed = false; }}
              class="-ml-2 inline-flex h-7 max-sm:min-h-10 items-center gap-1.5 rounded-ui px-2 text-xs text-[var(--text-tertiary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
            >
              <ChevronRight size="14" strokeWidth="1.7" aria-hidden="true" />
              <span>{$locale === 'ru' ? 'Свойства' : 'Properties'}{filledPropCount > 0 ? ` (${filledPropCount})` : ''}</span>
            </button>
          {:else}
            {#if filledPropCount > 0}
              <div class="space-y-0.5 text-xs">
                {#each statusProps as prop (prop.key)}
                  <div class="grid min-h-7 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2" data-testid="property-status-row">
                    <span class="flex min-w-0 items-center gap-1.5 text-[var(--text-tertiary)]">
                      <SlidersHorizontal size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span class="truncate">{isStatusPropKey(prop.key) ? ($locale === 'ru' ? 'Статус' : 'Status') : prop.key}</span>
                    </span>
                    <button
                      type="button"
                      data-panel-anchor="properties"
                      on:click={() => togglePanel('properties')}
                      class="justify-self-start inline-flex min-h-7 max-sm:min-h-11 max-w-full flex-wrap items-center gap-1 rounded-ui px-2 py-0.5 text-left transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)]"
                    >
                      {#if prop.type === 'checkbox'}
                        <span class="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                          {#if prop.value}
                            <CheckSquare size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                          {:else}
                            <Square size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                          {/if}
                          <span>{$locale === 'ru' ? (prop.value ? 'Да' : 'Нет') : (prop.value ? 'Yes' : 'No')}</span>
                        </span>
                      {:else if Array.isArray(prop.value)}
                        {#each prop.value as item, itemIndex (`${prop.key}-${itemIndex}-${item}`)}
                          <span class="rounded-ui bg-[color-mix(in_srgb,var(--ui-accent)_12%,transparent)] px-2.5 py-0.5 font-medium tracking-normal text-[var(--ui-accent-text)]">{item}</span>
                        {/each}
                      {:else}
                        <span class="truncate rounded-ui bg-[color-mix(in_srgb,var(--ui-accent)_12%,transparent)] px-2.5 py-0.5 font-medium tracking-normal text-[var(--ui-accent-text)]">{prop.value}</span>
                      {/if}
                    </button>
                  </div>
                {/each}
                {#if dueText}
                  <div class="grid min-h-7 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2" data-testid="property-due-row">
                    <span class="flex items-center gap-1.5 text-[var(--text-tertiary)]">
                      <CalendarDays size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span class="truncate">{$localizedText.editor.footer.due}</span>
                    </span>
                    <div class="relative flex min-w-0 items-center" data-panel-anchor="due">
                      <button
                        type="button"
                        data-testid="property-due-button"
                        aria-haspopup="dialog"
                        aria-expanded={openPanel === 'due'}
                        aria-label={dueLabel || $localizedText.editor.footer.due}
                        on:click={() => togglePanel('due')}
                        class="inline-flex h-7 max-sm:min-h-11 items-center rounded-ui px-2 transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] {openPanel === 'due' ? 'bg-[var(--bg-secondary)]' : ''} {dueStatus === 'overdue' ? 'text-[var(--red-text)]' : dueStatus === 'today' ? 'text-[var(--yellow-text)]' : 'text-[var(--text-primary)]'}"
                      >
                        <span>{dueText}</span>
                      </button>
                      {#if openPanel === 'due'}
                        <slot name="due" />
                      {/if}
                    </div>
                  </div>
                {/if}
                {#if visibleTags.length > 0}
                  <div class="grid min-h-7 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2" data-testid="property-tags-row">
                    <span class="flex items-center gap-1.5 text-[var(--text-tertiary)]">
                      <Tag size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span class="truncate">{$localizedText.editor.footer.tags}</span>
                    </span>
                    <div class="relative flex min-w-0 items-center" data-panel-anchor="tags">
                      <button
                        type="button"
                        data-testid="property-tags-button"
                        aria-haspopup="dialog"
                        aria-expanded={openPanel === 'tags'}
                        aria-label={tagsLabel || $localizedText.editor.footer.tags}
                        on:click={() => togglePanel('tags')}
                        class="inline-flex min-h-7 max-sm:min-h-11 max-w-full flex-wrap items-center gap-1 rounded-ui px-2 py-0.5 transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] {openPanel === 'tags' ? 'bg-[var(--bg-secondary)]' : ''}"
                      >
                        {#each visibleTags as tag (tag)}
                          <span class="rounded-ui bg-[var(--bg-secondary)] px-1.5 py-0.5 text-[var(--text-secondary)]">#{tag}</span>
                        {/each}
                        {#if extraTagCount > 0}
                          <span class="tabular-nums text-[var(--text-tertiary)]">+{extraTagCount}</span>
                        {/if}
                      </button>
                      {#if openPanel === 'tags'}
                        <slot name="tags" />
                      {/if}
                    </div>
                  </div>
                {/if}
                {#if hasTasks}
                  <div class="grid min-h-7 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
                    <span class="flex items-center gap-1.5 text-[var(--text-tertiary)]">
                      <CheckSquare size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span class="truncate">{$localizedText.sidebar.tasks}</span>
                    </span>
                    <div
                      class="flex h-7 items-center gap-2 px-2 text-[var(--text-secondary)]"
                      data-testid="task-progress"
                      title={taskProgress.isComplete
                        ? $localizedText.editorHeader.taskProgress.complete
                        : $localizedText.editorHeader.taskProgress.percent(taskProgress.percent)}
                    >
                      <span
                        class="h-1.5 w-12 overflow-hidden rounded-ui bg-[var(--bg-secondary)]"
                        role="progressbar"
                        aria-valuemin="0"
                        aria-valuemax="100"
                        aria-valuenow={taskProgress.percent}
                      >
                        <span
                          class="block h-full rounded-ui transition-[width] duration-300"
                          class:bg-[var(--green)]={taskProgress.isComplete}
                          class:bg-[var(--text-tertiary)]={!taskProgress.isComplete}
                          style={`width: ${taskProgress.percent}%`}
                        ></span>
                      </span>
                      <span class="tabular-nums">
                        {$localizedText.editorHeader.taskProgress.label(taskProgress.done, taskProgress.total)}
                      </span>
                    </div>
                  </div>
                {/if}
                {#if safeSourceHost}
                  <div class="grid min-h-7 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
                    <span class="flex items-center gap-1.5 text-[var(--text-tertiary)]">
                      <Globe size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span class="truncate">{$locale === 'ru' ? 'Источник' : 'Source'}</span>
                    </span>
                    <a
                      href={sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="note-source-url"
                      class="justify-self-start inline-flex h-7 max-sm:min-h-11 items-center px-2 text-[var(--text-secondary)] underline decoration-dotted underline-offset-2 hover:text-[var(--text-primary)]"
                    >{safeSourceHost}</a>
                  </div>
                {/if}
                {#each otherExtraProps as prop (prop.key)}
                  <div class="grid min-h-7 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
                    <span class="flex min-w-0 items-center gap-1.5 text-[var(--text-tertiary)]">
                      <SlidersHorizontal size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span class="truncate">{isStatusPropKey(prop.key) ? ($locale === 'ru' ? 'Статус' : 'Status') : prop.key}</span>
                    </span>
                    <button
                      type="button"
                      data-panel-anchor="properties"
                      on:click={() => togglePanel('properties')}
                      class="justify-self-start inline-flex min-h-7 max-sm:min-h-11 max-w-full flex-wrap items-center gap-1 rounded-ui px-2 py-0.5 text-left text-[var(--text-primary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)]"
                    >
                      {#if prop.type === 'checkbox'}
                        <span class="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                          {#if prop.value}
                            <CheckSquare size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                          {:else}
                            <Square size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                          {/if}
                          <span>{$locale === 'ru' ? (prop.value ? 'Да' : 'Нет') : (prop.value ? 'Yes' : 'No')}</span>
                        </span>
                      {:else if Array.isArray(prop.value)}
                        {#each prop.value as item, itemIndex (`${prop.key}-${itemIndex}-${item}`)}
                          <span class="rounded-ui bg-[var(--bg-secondary)] px-1.5 py-0.5 text-[var(--text-secondary)]">{item}</span>
                        {/each}
                      {:else}
                        <span class="truncate">{prop.value}</span>
                      {/if}
                    </button>
                  </div>
                {/each}
              </div>
            {/if}
            <div class="mt-1 flex flex-wrap items-center justify-between gap-2">
              <div class="-ml-2 flex flex-wrap items-center gap-1">
                {#if visibleTags.length === 0}
                  <div class="relative" data-panel-anchor="tags">
                    <button
                      type="button"
                      data-testid="property-tags-button"
                      aria-haspopup="dialog"
                      aria-expanded={openPanel === 'tags'}
                      aria-label={tagsLabel || $localizedText.editor.footer.tags}
                      on:click={() => togglePanel('tags')}
                      class="inline-flex h-6 max-sm:min-h-11 items-center gap-1.5 rounded-ui px-2 text-xs text-[var(--text-tertiary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] {openPanel === 'tags' ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : ''}"
                    >
                      <Plus size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span>{$localizedText.editor.footer.tags}</span>
                    </button>
                    {#if openPanel === 'tags'}
                      <slot name="tags" />
                    {/if}
                  </div>
                {/if}
                {#if !dueText}
                  <div class="relative" data-panel-anchor="due">
                    <button
                      type="button"
                      data-testid="property-due-button"
                      aria-haspopup="dialog"
                      aria-expanded={openPanel === 'due'}
                      aria-label={dueLabel || $localizedText.editor.footer.due}
                      on:click={() => togglePanel('due')}
                      class="inline-flex h-6 max-sm:min-h-11 items-center gap-1.5 rounded-ui px-2 text-xs text-[var(--text-tertiary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] {openPanel === 'due' ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : ''}"
                    >
                      <Plus size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span>{$localizedText.editor.footer.due}</span>
                    </button>
                    {#if openPanel === 'due'}
                      <slot name="due" />
                    {/if}
                  </div>
                {/if}
                {#if propertiesAvailable}
                  <div class="relative" data-panel-anchor="properties">
                    <button
                      type="button"
                      data-testid="property-add-field"
                      aria-haspopup="dialog"
                      aria-expanded={openPanel === 'properties'}
                      on:click={() => togglePanel('properties')}
                      class="inline-flex h-6 max-sm:min-h-11 items-center gap-1.5 rounded-ui px-2 text-xs text-[var(--text-tertiary)] opacity-75 transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] hover:opacity-100 {openPanel === 'properties' ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)] opacity-100' : ''}"
                    >
                      <Plus size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span>{$locale === 'ru' ? 'Добавить поле' : 'Add property'}</span>
                    </button>
                    {#if openPanel === 'properties'}
                      <slot name="properties" />
                    {/if}
                  </div>
                {/if}
                {#if relatedCount > 0}
                  <div class="relative" data-panel-anchor="related">
                    <button
                      type="button"
                      bind:this={triggers.related}
                      data-testid="property-related-button"
                      aria-haspopup="dialog"
                      aria-expanded={openPanel === 'related'}
                      aria-label={`${$localizedText.editor.localNavigation}: ${relatedCount}`}
                      on:click={() => togglePanel('related')}
                      class="inline-flex h-6 max-sm:min-h-11 items-center gap-1.5 rounded-ui px-2 text-xs tabular-nums text-[var(--text-tertiary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] {openPanel === 'related' ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]' : ''}"
                    >
                      <Link2 size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
                      <span>{$localizedText.editor.footer.links} ({relatedCount})</span>
                    </button>
                    {#if openPanel === 'related'}
                      <slot name="related" />
                    {/if}
                  </div>
                {/if}
              </div>
              {#if filledPropCount > 0}
                <button
                  type="button"
                  data-testid="properties-collapse-toggle"
                  aria-expanded="true"
                  on:click={() => { propsCollapsed = true; }}
                  class="-mr-2 inline-flex h-6 max-sm:min-h-11 items-center gap-1 rounded-ui px-2 text-xs text-[var(--text-tertiary)] opacity-75 transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] hover:opacity-100"
                >
                  <ChevronUp size="12" strokeWidth="1.7" aria-hidden="true" />
                  <span>{$locale === 'ru' ? 'Свернуть' : 'Hide'}</span>
                </button>
              {/if}
            </div>
          {/if}
          {#if saveError && saveLine}
            <div class="mt-1 flex items-center gap-1.5 text-xs text-[var(--red-text)] md:hidden" role="status">
              <span>{saveLine}</span>
              {#if saveFailed}
                <Button variant="text" size="sm" class="shrink-0 font-normal normal-case max-sm:min-h-10" on:click={onRetrySave}>{$localizedText.editor.retry}</Button>
              {/if}
            </div>
          {/if}
          {#if !splitMode}
            <div class="mt-3 border-b border-[color-mix(in_srgb,var(--border-subtle)_70%,transparent)]"></div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
  </div>
  </div>
  {/if}
</header>

<style>
  .header-root {
    transition: padding-bottom 320ms cubic-bezier(0.4, 0, 0.2, 1), border-color 260ms ease;
  }
  .header-fold-shell {
    display: grid;
    grid-template-rows: 1fr;
    opacity: 1;
    will-change: grid-template-rows, opacity;
    transition: grid-template-rows 320ms cubic-bezier(0.4, 0, 0.2, 1), opacity 240ms ease;
  }
  .header-fold-shell[data-folded='true'] {
    grid-template-rows: 0fr;
    opacity: 0;
    pointer-events: none;
  }
  .header-fold-content {
    transform: translateY(0);
    will-change: transform;
    transition: transform 320ms cubic-bezier(0.4, 0, 0.2, 1);
  }
  .header-fold-shell[data-folded='true'] .header-fold-content {
    transform: translateY(-24px);
  }
  @keyframes compact-title-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
  .header-compact-title {
    animation: compact-title-in 280ms cubic-bezier(0.4, 0, 0.2, 1);
  }
  @media (prefers-reduced-motion: reduce) {
    .header-root,
    .header-fold-shell,
    .header-fold-content {
      transition: none;
    }
    .header-compact-title {
      animation: none;
    }
  }
  /* The meta line is one sentence: the parts follow each other separated by commas. The date is always
     there and always first, so every part after it ends with a comma and the last one does not. */
  .meta-part::after {
    content: ',';
  }
  .meta-part:last-of-type::after {
    content: none;
  }
</style>
