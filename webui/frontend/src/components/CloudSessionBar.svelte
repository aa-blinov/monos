<script>
  import { Button, FieldControl, FormField } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';
  import { cloudErrorText, invite, logout } from '../lib/cloud/session.js';

  // The Cloud account bar above the app: the visible mode, the account email,
  // the owner-only Invite action, and Logout. It deliberately carries no Local
  // path, Git, or terminal action — those capabilities do not exist here.
  // Logout revokes and then reloads the whole document (see lib/cloud/session.js).

  export let user = null;
  export let verified = false;

  let inviteOpen = false;
  let inviteEmail = '';
  let busy = false;
  let error = '';
  let notice = '';

  $: canInvite = verified && user?.role === 'owner';

  function toggleInvite() {
    inviteOpen = !inviteOpen;
    error = '';
    notice = '';
  }

  async function sendInvite() {
    error = '';
    notice = '';
    busy = true;
    try {
      await invite({ email: inviteEmail });
      notice = $localizedText.cloud.inviteSent;
      inviteEmail = '';
    } catch (err) {
      error = cloudErrorText(err, $localizedText);
    } finally {
      busy = false;
    }
  }

  async function signOut() {
    error = '';
    notice = '';
    busy = true;
    try {
      await logout();
    } catch (err) {
      // The revoke did not happen: the session stays and the error says so.
      error = cloudErrorText(err, $localizedText);
      busy = false;
    }
  }
</script>

<div class="border-b border-[var(--border-subtle)] bg-[var(--bg-primary)]" data-testid="cloud-session-bar">
  <div class="flex items-center gap-3 px-4 py-2">
    <span
      class="rounded-ui border border-[var(--border-subtle)] px-2 py-0.5 text-[length:var(--text-whisper)] font-bold uppercase tracking-[0.2em] text-[var(--text-tertiary)]"
      data-testid="cloud-mode"
    >{$localizedText.cloud.mode}</span>
    <span class="min-w-0 flex-1 truncate text-sm text-[var(--text-secondary)]" data-testid="cloud-account-email">{user?.email ?? ''}</span>
    {#if canInvite}
      <Button variant="secondary" size="sm" disabled={busy} on:click={toggleInvite}>{$localizedText.cloud.invite}</Button>
    {/if}
    <Button variant="text" size="sm" disabled={busy} on:click={signOut}>{$localizedText.cloud.logout}</Button>
  </div>

  {#if inviteOpen && canInvite}
    <form class="flex flex-wrap items-end gap-3 px-4 pb-3" data-testid="cloud-invite-form" on:submit|preventDefault={sendInvite}>
      <div class="min-w-56 flex-1">
        <FormField label={$localizedText.cloud.inviteEmailLabel} forId="cloud-invite-email">
          <FieldControl id="cloud-invite-email" type="email" bind:value={inviteEmail} disabled={busy} autocomplete="off" class="w-full" />
        </FormField>
      </div>
      <Button variant="primary" size="sm" type="submit" disabled={busy} loading={busy}>{$localizedText.cloud.inviteSend}</Button>
      {#if notice}
        <p role="status" class="w-full text-xs text-[var(--text-tertiary)]">{notice}</p>
      {/if}
    </form>
  {/if}

  {#if error}
    <p role="alert" class="px-4 pb-2 text-xs text-[var(--red-text)]">{error}</p>
  {/if}
</div>
