<script>
  import { Avatar, Badge, Button, Notice, TextField } from '@monos/ui';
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

<div class="border-b border-line bg-canvas text-ink" data-testid="cloud-session-bar">
  <div class="flex items-center gap-3 px-4 py-2">
    <span data-testid="cloud-mode" class="inline-flex shrink-0 items-center">
      <Badge tone="accent" dot>{$localizedText.cloud.mode}</Badge>
    </span>
    <div class="flex min-w-0 flex-1 items-center gap-2">
      <Avatar name={user?.email ?? ''} size="xs" />
      <span class="min-w-0 truncate text-sm text-ink-soft" data-testid="cloud-account-email">{user?.email ?? ''}</span>
    </div>
    {#if canInvite}
      <Button variant="secondary" size="sm" disabled={busy} on:click={toggleInvite}>{$localizedText.cloud.invite}</Button>
    {/if}
    <Button variant="quiet" size="sm" disabled={busy} on:click={signOut}>{$localizedText.cloud.logout}</Button>
  </div>

  {#if inviteOpen && canInvite}
    <form class="flex flex-wrap items-end gap-3 border-t border-line bg-surface px-4 py-3" data-testid="cloud-invite-form" on:submit|preventDefault={sendInvite}>
      <div class="min-w-56 flex-1">
        <TextField
          id="cloud-invite-email"
          type="email"
          variant="boxed"
          size="sm"
          label={$localizedText.cloud.inviteEmailLabel}
          bind:value={inviteEmail}
          disabled={busy}
          autocomplete="off"
        />
      </div>
      <Button variant="primary" size="sm" type="submit" disabled={busy} loading={busy}>{$localizedText.cloud.inviteSend}</Button>
      {#if notice}
        <div class="w-full">
          <Notice tone="success">{notice}</Notice>
        </div>
      {/if}
    </form>
  {/if}

  {#if error}
    <div class="px-4 pb-3">
      <Notice tone="danger">{error}</Notice>
    </div>
  {/if}
</div>
