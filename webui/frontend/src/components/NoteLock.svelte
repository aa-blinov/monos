<script>
  import { createEventDispatcher } from 'svelte';
  import { localizedText } from '../lib/strings.js';
  import { flushOpenNote } from '../lib/note-refresh.js';
  import { Button, FieldControl } from '@monos/ui';
  import { lockNoteRequest, relockNoteRequest, unprotectNoteRequest } from '../lib/editor-api.js';
  import { lockE2eeSession } from '../lib/cloud/e2ee.js';
  import { navigate } from '../lib/router.js';

  // Locking controls of the open note: seal it with a passphrase, close it again, or remove the lock.
  export let filePath = '';
  export let locked = false;
  export let unlocked = false;
  export let e2ee = false;
  export let labelClass = 'mb-2 text-[length:var(--text-whisper)] font-bold uppercase text-[var(--text-tertiary)] tracking-[0.2em]';

  const dispatch = createEventDispatcher();

  let passphrase = '';
  let repeat = '';
  let busy = false;
  let error = '';

  // Pending typing is saved first, so the next autosave cannot undo the change made here.
  async function run(action) {
    error = '';
    busy = true;
    try {
      if (!(await flushOpenNote())) return;
      await action();
      dispatch('changed');
      return true;
    } catch (failure) {
      console.error('Lock action failed:', failure);
      error = failure?.status === 403 ? $localizedText.lock.wrongPassphrase : $localizedText.lock.actionFailed;
      return false;
    } finally {
      busy = false;
    }
  }

  async function lock() {
    if (!passphrase) {
      error = $localizedText.lock.passphraseRequired;
      return;
    }
    if (passphrase !== repeat) {
      error = $localizedText.lock.passphraseMismatch;
      return;
    }
    if (await run(() => lockNoteRequest(filePath, passphrase))) {
      passphrase = '';
      repeat = '';
    }
  }

  async function removeLock() {
    if (!passphrase) {
      error = $localizedText.lock.passphraseRequired;
      return;
    }
    if (await run(() => unprotectNoteRequest(filePath, passphrase))) passphrase = '';
  }

  function relock() {
    run(() => relockNoteRequest(filePath));
  }
</script>

<section class="space-y-2.5" data-testid="note-lock">
  <p class={labelClass}>{$localizedText.lock.title}</p>
  {#if e2ee && !locked}
    <p class="text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.lock.openForSession}</p>
    <div class="flex flex-wrap items-center justify-end gap-2 pt-1">
      <Button variant="quiet" size="sm" class="h-7 px-2 text-xs font-medium normal-case tracking-normal max-sm:min-h-11" on:click={() => navigate('/settings')}>{$localizedText.lock.manageE2ee}</Button>
      <Button variant="secondary" size="sm" disabled={busy} class="h-7 px-3 text-xs font-medium normal-case tracking-normal max-sm:min-h-11" on:click={() => { lockE2eeSession(); dispatch('changed'); }}>{$localizedText.lock.lockKeyNow}</Button>
    </div>
  {:else if !locked}
    <form class="space-y-2.5" on:submit|preventDefault={lock}>
      <p class="text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.lock.lockHint}</p>
      <div class="space-y-1.5">
        <FieldControl variant="boxed" size="sm" type="password" bind:value={passphrase} disabled={busy} autocomplete="new-password" placeholder={$localizedText.lock.passphrase} aria-label={$localizedText.lock.passphrase} class="w-full" />
        <FieldControl variant="boxed" size="sm" type="password" bind:value={repeat} disabled={busy} autocomplete="new-password" placeholder={$localizedText.lock.repeatPassphrase} aria-label={$localizedText.lock.repeatPassphrase} class="w-full" />
      </div>
      <div class="flex justify-end pt-1">
        <Button variant="secondary" size="sm" type="submit" disabled={busy} class="h-7 px-3 text-xs font-medium normal-case tracking-normal max-sm:min-h-11">{$localizedText.lock.lockButton}</Button>
      </div>
    </form>
  {:else if unlocked}
    <p class="text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.lock.openForSession}</p>
    <div class="flex justify-end">
      <Button variant="secondary" size="sm" disabled={busy} class="h-7 px-3 text-xs font-medium normal-case tracking-normal max-sm:min-h-11" on:click={relock}>{$localizedText.lock.relock}</Button>
    </div>
    <form class="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5" on:submit|preventDefault={removeLock}>
      <p class="text-xs leading-relaxed text-[var(--text-tertiary)]">{$localizedText.lock.removeLockHint}</p>
      <FieldControl variant="boxed" size="sm" type="password" bind:value={passphrase} disabled={busy} autocomplete="off" placeholder={$localizedText.lock.passphrase} aria-label={$localizedText.lock.passphrase} class="w-full" />
      <div class="flex justify-end pt-1">
        <Button variant="secondary" size="sm" type="submit" disabled={busy} class="h-7 px-3 text-xs font-medium normal-case tracking-normal max-sm:min-h-11">{$localizedText.lock.removeLock}</Button>
      </div>
    </form>
  {/if}
  {#if error}
    <p role="alert" class="text-xs text-[var(--red-text)]">{error}</p>
  {/if}
</section>
