<script context="module">
  export function getFileFromCleanPath(cleanPath) {
    if (!cleanPath) return null;

    // The router has decoded the address already; a second decode broke "100% done" and turned "a%2Fb" into "a/b".
    const decodedPath = cleanPath;
    const fullPath = `notes/${decodedPath}`;
    const name = decodedPath.split('/').pop();

    return { path: fullPath, name, isDir: false };
  }

  /**
   * Opens the route key through the vault runtime. The key is the note's whole
   * identity, its UUID, and the adapter answers with the ref and the snapshot.
   * A path-only key fails with note_ref_required before any transport.
   *
   * @returns {Promise<{currentFile: object|null, initialSnapshot: object|null}>}
   */
  export async function openNoteRoute(runtime, cleanPath) {
    const opened = await runtime.adapter.openRoute(cleanPath);
    const ref = opened.ref;
    return {
      currentFile: { path: ref.path, name: ref.name, isDir: false, id: ref.id, portablePath: ref.portablePath, ref },
      // Task 6 adopts the snapshot inside the Editor; Task 5 only hands it over.
      initialSnapshot: opened.snapshot ?? null,
    };
  }
</script>

<script>
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import Editor from './Editor.svelte';
  import PageLoader from './PageLoader.svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { localizedText } from '../lib/strings.js';

  const dispatch = createEventDispatcher();

  export let path = "";
  // A command from the native menu: the open note changes its view.
  export let editorCommand = null;
  export let showCloudAccount = true;
  let currentFile = null;
  let initialSnapshot = null;
  let routeError = null;
  let switching = false;
  let openSeq = 0;
  let readyDispatched = false;

  function emitReady() {
    if (readyDispatched) return;
    readyDispatched = true;
    dispatch('ready');
  }

  // A newer route supersedes an answer still in flight.
  async function open(cleanPath) {
    const seq = ++openSeq;
    routeError = null;
    if (!cleanPath) {
      // An empty address intentionally unmounts the editor.
      currentFile = null;
      initialSnapshot = null;
      switching = false;
      emitReady();
      return;
    }
    if (currentFile) switching = true;
    try {
      const opened = await openNoteRoute(getVaultRuntime(), cleanPath);
      if (seq !== openSeq) return;
      // Swap only on success: the previous editor stays mounted while the new
      // route resolves, so its own previous-note save path (the load lifecycle's
      // save gate) runs exactly as before instead of the destroy-time save.
      currentFile = opened.currentFile;
      initialSnapshot = opened.initialSnapshot;
      if (!currentFile) emitReady();
    } catch (err) {
      if (seq !== openSeq) return;
      // note_ref_required and friends: the address carries no identity this
      // vault can open. Say so without destroying the previous editor.
      routeError = err;
      emitReady();
    } finally {
      if (seq === openSeq) switching = false;
    }
  }

  $: open(path);
  $: canRetryRoute = Boolean(routeError && routeError.code !== 'note_ref_required' && routeError.status !== 404);

  // The Editor adopts the initialSnapshot once; the spread hands it over only when
  // the open produced one.
  $: editorSnapshot = initialSnapshot ? { initialSnapshot } : {};
</script>

{#if currentFile}
  <div class="relative flex h-full flex-col">
    {#if switching}
      <div class="monos-loader-fade pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5 bg-[var(--monos-cta)] opacity-70" aria-hidden="true"></div>
    {/if}
    {#if routeError}
      <!-- The previous note stays open; the refused address says so above it. -->
      <section class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3" data-testid="note-route-unavailable">
        <p class="text-sm text-[var(--text-secondary)]">{$localizedText.app.unavailable.noteText}</p>
        {#if canRetryRoute}
          <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => void open(path)}>{$localizedText.cloud.retry}</Button>
        {/if}
      </section>
    {/if}
    <div class="min-h-0 flex-1">
      <Editor
        {currentFile}
        {editorCommand}
        {routeError}
        {showCloudAccount}
        requestedRouteKey={path}
        {...editorSnapshot}
        on:navigate={(e) => dispatch('navigate', e.detail)}
        on:goHome={() => dispatch('goHome')}
        on:openSettings={() => dispatch('openSettings')}
        on:openInbox={() => dispatch('openInbox')}
        on:openHelp={() => dispatch('openHelp')}
        on:renamed={(e) => dispatch('renamed', e.detail)}
        on:fileDeleted={() => dispatch('fileDeleted')}
        on:fileOpened={(e) => { emitReady(); dispatch('fileOpened', e.detail); }}
        on:fileSaved={(e) => dispatch('fileSaved', e.detail)}
        on:noteColorChanged={(e) => dispatch('noteColorChanged', e.detail)}
        on:revealInTree={(e) => dispatch('revealInTree', e.detail)}
        on:showOnMap={(e) => dispatch('showOnMap', e.detail)}
        on:openFolderShare={(e) => dispatch('openFolderShare', e.detail)}
      />
    </div>
  </div>
{:else if routeError}
  <section class="flex h-full flex-col items-center justify-center gap-3 px-4 py-8 text-center" data-testid="note-route-unavailable">
    <p class="text-sm text-[var(--text-secondary)]">{$localizedText.app.unavailable.noteText}</p>
    <div class="flex flex-wrap items-center justify-center gap-2">
      {#if canRetryRoute}
        <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => void open(path)}>{$localizedText.cloud.retry}</Button>
      {/if}
      <Button variant="text" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => dispatch('goHome')}>{$localizedText.app.notFound.home}</Button>
    </div>
  </section>
{:else}
  <div class="flex h-full flex-col">
    <div class="min-h-14 shrink-0 border-b border-[var(--monos-hairline)] bg-[var(--bg-primary)]" aria-hidden="true"></div>
    <PageLoader full />
  </div>
{/if}
