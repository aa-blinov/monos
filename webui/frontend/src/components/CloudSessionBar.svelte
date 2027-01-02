<script>
  import { pop } from '../lib/motion.js';
  import { createEventDispatcher, tick } from 'svelte';
  import { Avatar, Button, Modal, Notice, Portal, TextField } from '@monos/ui';
  import { Bell, ChevronDown, HelpCircle, LogOut, Settings, UserPlus } from 'lucide-svelte';
  import { menuItemClass, menuPanelClass, menuSeparatorClass } from '../lib/menu-style.js';
  import { locale, localizedText } from '../lib/strings.js';
  import { cloudUnreadCount } from '../lib/cloud/notifications.js';
  import { cloudErrorText, invite, logout } from '../lib/cloud/session.js';

  // Compact Cloud account menu mounted on the right side of the app header:
  // avatar trigger opening a portaled dropdown with the account email,
  // owner-only Invite (opens a modal), Settings, and Logout. Logout revokes and then reloads the whole document.

  export let user = null;
  export let verified = false;
  export let showSettings = true;
  export let showInbox = true;
  export let showHelp = true;
  export let variant = 'avatar'; // 'avatar' | 'workspace'
  export let isDark = false;

  const dispatch = createEventDispatcher();

  let rootEl = null;
  let triggerEl = null;
  let menuEl = null;
  let menuOpen = false;
  let menuPos = { top: 0, left: null, right: 8 };

  let inviteOpen = false;
  let inviteEmail = '';
  let busy = false;
  let error = '';
  let notice = '';

  $: canInvite = verified && user?.role === 'owner';
  $: canShowSettings = verified && showSettings;
  $: canShowInbox = verified && showInbox;
  $: canShowHelp = verified && showHelp;
  $: triggerLabel = variant === 'workspace'
    ? `${user?.email || 'Monos'} (${$localizedText.sidebar.settings})`
    : (user?.email || $localizedText.cloud.accountMenu);

  function updateMenuPosition() {
    if (!triggerEl || typeof window === 'undefined') return;
    const rect = triggerEl.getBoundingClientRect();
    if (variant === 'workspace') {
      menuPos = {
        top: Math.max(8, Math.round(rect.bottom + 6)),
        left: Math.max(8, Math.round(rect.left)),
        right: null,
      };
      return;
    }
    menuPos = {
      top: Math.max(8, Math.round(rect.bottom + 6)),
      left: null,
      right: Math.max(8, Math.round(window.innerWidth - rect.right)),
    };
  }

  async function toggleMenu() {
    if (menuOpen) {
      closeMenu();
      return;
    }
    error = '';
    notice = '';
    updateMenuPosition();
    menuOpen = true;
    await tick();
    updateMenuPosition();
    menuEl?.focus({ preventScroll: true });
  }

  function closeMenu({ restoreFocus = false } = {}) {
    if (!menuOpen) return;
    menuOpen = false;
    if (restoreFocus) triggerEl?.focus();
  }

  function handleWindowClick(event) {
    if (!menuOpen) return;
    const target = event.target;
    if (rootEl?.contains(target) || menuEl?.contains(target)) return;
    closeMenu();
  }

  function handleWindowKeydown(event) {
    if (!menuOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu({ restoreFocus: true });
    }
  }

  function handleMenuKeydown(event) {
    const items = [...(menuEl?.querySelectorAll('[role="menuitem"]') ?? [])].filter((el) => !el.disabled);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
    } else if (event.key === 'Tab') {
      closeMenu({ restoreFocus: false });
    }
  }

  function handleWindowResizeOrScroll() {
    if (menuOpen) updateMenuPosition();
  }

  function openInvite() {
    menuOpen = false;
    error = '';
    notice = '';
    inviteOpen = true;
  }

  function closeInvite() {
    inviteOpen = false;
    inviteEmail = '';
    error = '';
    notice = '';
    tick().then(() => triggerEl?.focus());
  }

  function handleOpenSettings() {
    menuOpen = false;
    dispatch('openSettings');
  }

  function handleOpenInbox() {
    menuOpen = false;
    dispatch('openInbox');
  }

  function handleOpenHelp() {
    menuOpen = false;
    dispatch('openHelp');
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

<svelte:window
  on:click={handleWindowClick}
  on:keydown={handleWindowKeydown}
  on:resize={handleWindowResizeOrScroll}
  on:scroll|capture={handleWindowResizeOrScroll}
/>

<div bind:this={rootEl} class="relative {variant === 'workspace' ? 'min-w-0' : 'shrink-0'}" data-testid="cloud-session-bar">
  {#if variant === 'workspace'}
    <button
      bind:this={triggerEl}
      type="button"
      data-testid="cloud-account-menu-trigger"
      aria-label={triggerLabel}
      title={triggerLabel}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      on:click={toggleMenu}
      class="inline-flex h-9 min-w-0 max-w-full items-center gap-2 rounded-ui px-2 text-base font-semibold text-[var(--text-primary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_75%,transparent)]"
    >
      <img src={isDark ? '/brand-mark-dark.png?v=4' : '/brand-mark.png?v=4'} width="24" height="24" decoding="async" alt="" class="h-6 w-6 shrink-0 object-contain" aria-hidden="true" />
      <span class="truncate">Monos</span>
      <ChevronDown size="14" strokeWidth="1.7" class="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
    </button>
  {:else}
    <button
      bind:this={triggerEl}
      type="button"
      data-testid="cloud-account-menu-trigger"
      aria-label={triggerLabel}
      title={triggerLabel}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      on:click={toggleMenu}
      class="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] lg:h-10 lg:w-10"
    >
      <Avatar name={user?.email ?? ''} size="sm" class="max-sm:!h-9 max-sm:!w-9" />
      {#if $cloudUnreadCount > 0}
        <span class="pointer-events-none absolute right-2 top-2 inline-block h-2 w-2 rounded-full bg-[var(--monos-cta)]" data-testid="cloud-unread-dot" aria-hidden="true"></span>
      {/if}
    </button>
  {/if}

  {#if menuOpen}
    <Portal>
      <div
        bind:this={menuEl}
        in:pop out:pop
        role="menu"
        tabindex="-1"
        aria-label={$localizedText.cloud.accountMenu}
        data-testid="cloud-account-menu"
        on:keydown={handleMenuKeydown}
        class="fixed z-[120] max-h-[calc(100dvh-4rem)] min-w-60 w-max max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto {menuPanelClass}"
        style="top: {menuPos.top}px; {menuPos.left !== null ? `left: ${menuPos.left}px;` : `right: ${menuPos.right}px;`}"
      >
        <div class="flex items-center gap-2 px-3 py-2">
          <Avatar name={user?.email ?? ''} size="xs" />
          <span class="min-w-0 flex-1 truncate text-xs font-medium text-ink" data-testid="cloud-account-email">{user?.email ?? ''}</span>
        </div>
        <div class={menuSeparatorClass} role="separator"></div>
        {#if canShowInbox}
          <Button variant="quiet" size="md" type="button" role="menuitem" data-testid="cloud-menu-inbox" class={menuItemClass} disabled={busy} on:click={handleOpenInbox}>
            <Bell size="14" strokeWidth="1.7" aria-hidden="true" />
            <span class="flex-1 text-left">{$locale === 'ru' ? 'Входящие' : 'Inbox'}</span>
            {#if $cloudUnreadCount > 0}
              <span class="inline-flex h-5 min-w-5 items-center justify-center rounded-ui bg-[var(--monos-cta)] px-1 text-[length:var(--text-whisper)] font-semibold text-[var(--monos-cta-ink)]">{$cloudUnreadCount > 99 ? '99+' : $cloudUnreadCount}</span>
            {/if}
          </Button>
        {/if}
        {#if canInvite}
          <Button variant="quiet" size="md" type="button" role="menuitem" class={menuItemClass} disabled={busy} on:click={openInvite}>
            <UserPlus size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{$localizedText.cloud.invite}</span>
          </Button>
        {/if}
        {#if canShowSettings}
          <Button variant="quiet" size="md" type="button" role="menuitem" class={menuItemClass} disabled={busy} on:click={handleOpenSettings}>
            <Settings size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{$localizedText.sidebar.settings}</span>
            {#if variant === 'workspace'}
              <kbd aria-hidden="true" class="ml-auto rounded-ui border border-[var(--monos-hairline)] bg-[var(--bg-secondary)] px-1 py-0.5 font-mono text-[length:var(--text-whisper)] leading-none text-[var(--text-tertiary)]">G S</kbd>
            {/if}
          </Button>
        {/if}
        {#if canShowHelp}
          <Button variant="quiet" size="md" type="button" role="menuitem" data-testid="cloud-menu-help" class={menuItemClass} disabled={busy} on:click={handleOpenHelp}>
            <HelpCircle size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{$localizedText.sidebar.help}</span>
          </Button>
        {/if}
        {#if canShowInbox || canInvite || canShowSettings || canShowHelp}
          <div class={menuSeparatorClass} role="separator"></div>
        {/if}
        <Button variant="quiet" size="md" type="button" role="menuitem" class={menuItemClass} disabled={busy} on:click={signOut}>
          <LogOut size="14" strokeWidth="1.7" aria-hidden="true" />
          <span>{$localizedText.cloud.logout}</span>
        </Button>
        {#if error && !inviteOpen}
          <div class="px-2 pt-2">
            <Notice tone="danger">{error}</Notice>
          </div>
        {/if}
      </div>
    </Portal>
  {/if}

  {#if inviteOpen && canInvite}
    <Portal>
      <Modal
        open={true}
        title={$localizedText.cloud.invite}
        closeLabel={$localizedText.modal.close}
        on:close={closeInvite}
      >
        <form class="monos-calm space-y-4" data-testid="cloud-invite-form" on:submit|preventDefault={sendInvite}>
          <p class="text-xs leading-relaxed text-ink-soft">{$localizedText.cloud.settings.inviteHint}</p>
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
          {#if notice}
            <Notice tone="success">{notice}</Notice>
          {/if}
          {#if error}
            <Notice tone="danger">{error}</Notice>
          {/if}
          <div class="flex flex-wrap justify-end gap-2 pt-1 max-sm:flex-col-reverse max-sm:items-stretch">
            <Button variant="quiet" size="sm" type="button" class="normal-case tracking-normal font-medium" disabled={busy} on:click={closeInvite}>
              {$localizedText.modal.close}
            </Button>
            <Button variant="primary" size="sm" type="submit" class="monos-cta normal-case tracking-normal font-semibold" disabled={busy || !inviteEmail.trim()} loading={busy}>
              {$localizedText.cloud.inviteSend}
            </Button>
          </div>
        </form>
      </Modal>
    </Portal>
  {/if}
</div>
