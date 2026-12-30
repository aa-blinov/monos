<script>
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { Lock } from 'lucide-svelte';
  import { localizedText } from '../lib/strings.js';
  import { FieldControl } from '@monos/ui';
  import { unlockNoteRequest } from '../lib/editor-api.js';
  import { decryptE2eeNote, isClientE2eeNote, unlockE2eeSession } from '../lib/cloud/e2ee.js';

  // The screen a locked note shows instead of its text. Nothing of the note is loaded until it is unlocked.
  export let filePath = '';
  export let fileRef = null;
  export let e2ee = false;
  export let ciphertext = '';

  const dispatch = createEventDispatcher();

  let passphrase = '';
  let busy = false;
  let error = '';

  async function unlock() {
    if (!passphrase || busy) return;
    busy = true;
    error = '';
    try {
      if (e2ee && ciphertext && isClientE2eeNote(ciphertext)) {
        const plaintext = await decryptE2eeNote(ciphertext, passphrase);
        await unlockE2eeSession(passphrase);
        passphrase = '';
        dispatch('unlocked', { e2ee: true, content: plaintext });
        return;
      }
      await unlockNoteRequest(fileRef || filePath, passphrase);
      passphrase = '';
      dispatch('unlocked');
    } catch (failure) {
      error = (failure?.status === 403 || failure?.code === 'wrong_passphrase')
        ? $localizedText.lock.wrongPassphrase
        : $localizedText.lock.unlockFailed;
    } finally {
      busy = false;
    }
  }
</script>

<form class="w-full max-w-sm space-y-4 text-center" data-testid="locked-note" on:submit|preventDefault={unlock}>
  <Lock size="24" strokeWidth="1.7" aria-hidden="true" class="mx-auto text-[var(--text-secondary)]" />
  <h2 class="text-lg font-bold text-[var(--text-primary)]">{$localizedText.lock.lockedTitle}</h2>
  <p class="text-xs text-[var(--text-tertiary)]">{$localizedText.lock.lockedHint}</p>
  <FieldControl
    type="password"
    bind:value={passphrase}
    disabled={busy}
    autocomplete="off"
    placeholder={$localizedText.lock.passphrase}
    aria-label={$localizedText.lock.passphrase}
    class="text-center"
  />
  <Button variant="secondary" size="sm"
    type="submit"
    disabled={busy || !passphrase}
  >{$localizedText.lock.unlock}</Button>
  {#if error}
    <p role="alert" class="text-xs text-[var(--red-text)]">{error}</p>
  {/if}
</form>
