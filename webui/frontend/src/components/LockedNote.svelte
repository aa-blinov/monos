<script>
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { Lock } from 'lucide-svelte';
  import { localizedText } from '../lib/strings.js';
  import { FieldControl } from '@monos/ui';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { unlockNoteRequest } from '../lib/editor-api.js';
  import { decryptE2eeNote, isClientE2eeNote, resolveE2eeSecret, unlockE2eeSession } from '../lib/cloud/e2ee.js';

  // The screen a locked note shows instead of its text. Nothing of the note is loaded until it is unlocked.
  export let filePath = '';
  export let fileRef = null;
  export let e2ee = false;
  export let ciphertext = '';
  export let onBack = null;

  const dispatch = createEventDispatcher();

  let passphrase = '';
  let busy = false;
  let error = '';
  let lastKey = '';
  $: keyNow = `${fileRef?.id || ''}|${filePath || ''}`;
  $: if (keyNow !== lastKey) {
    lastKey = keyNow;
    passphrase = '';
    error = '';
  }

  async function unlock() {
    if (!passphrase || busy) return;
    busy = true;
    error = '';
    try {
      if (e2ee && ciphertext && isClientE2eeNote(ciphertext)) {
        const secret = await resolveE2eeSecret({ adapter: getVaultRuntime().adapter, passphrase, ciphertext });
        const plaintext = await decryptE2eeNote(ciphertext, secret);
        await unlockE2eeSession(secret);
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
    variant="boxed"
    type="password"
    bind:value={passphrase}
    disabled={busy}
    autocomplete="off"
    placeholder={$localizedText.lock.passphrase}
    aria-label={$localizedText.lock.passphrase}
    class="text-center"
  />
  <div class="flex flex-wrap items-center justify-center gap-2">
    {#if onBack}
      <Button variant="quiet" size="sm" type="button" class="normal-case tracking-normal font-medium max-sm:min-h-11" on:click={onBack}>
        {$localizedText.header.back}
      </Button>
    {/if}
    <Button variant="primary" size="sm"
      type="submit"
      class="monos-cta normal-case tracking-normal font-semibold max-sm:min-h-11"
      disabled={busy || !passphrase}
    >{$localizedText.lock.unlock}</Button>
  </div>
  {#if error}
    <p role="alert" class="text-xs text-[var(--red-text)]">{error}</p>
  {/if}
</form>
