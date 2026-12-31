<script>
  import { createEventDispatcher, onMount } from 'svelte';
  import { Button, IconButton } from '@monos/ui';
  import PageLoader from './PageLoader.svelte';
  import { Bell, Check, CheckCheck, FileText, Folder, MessageSquare } from 'lucide-svelte';
  import { get } from 'svelte/store';
  import {
    cloudNotifications,
    cloudNotificationsLoaded,
    cloudUnreadCount,
    markAllCloudNotificationsRead,
    markCloudNotificationRead,
    refreshCloudNotifications,
  } from '../lib/cloud/notifications.js';
  import { collabColorFor, collabDisplayName } from '../lib/cloud/collab-identity.js';
  import { interfaceDateTime } from '../lib/date-format.js';
  import { navigate } from '../lib/router.js';
  import { locale, localizedText } from '../lib/strings.js';

  const dispatch = createEventDispatcher();

  const initialItems = get(cloudNotifications) || [];
  let loading = !get(cloudNotificationsLoaded) && initialItems.length === 0;
  let busy = false;
  let error = '';
  let filter = get(cloudUnreadCount) === 0 && initialItems.length > 0 ? 'all' : 'unread'; // 'unread' | 'all'

  $: isRu = $locale === 'ru';
  $: labels = isRu
    ? {
        title: 'Входящие',
        unreadTab: 'Непрочитанные',
        allTab: 'Все',
        markAll: 'Прочитать все',
        markRead: 'Отметить прочитанным',
        emptyUnread: 'Непрочитанных уведомлений нет',
        emptyAll: 'Пока нет уведомлений',
        emptyHint: 'Здесь появляются упоминания @email, ответы на комментарии и открытые для вас разделы',
        someone: 'Пользователь',
        mention: (actor, title) => `${actor} упомянул вас${title ? ` в «${title}»` : ''}`,
        reply: (actor, title) => `${actor} оставил комментарий${title ? ` в «${title}»` : ''}`,
        folderShared: (actor, folder) => `${actor} открыл доступ к разделу «${folder}»`,
        noteShared: (actor, title) => `${actor} открыл доступ к заметке «${title}»`,
        permRead: 'Только чтение',
        permComment: 'Комментарии',
        permWrite: 'Чтение и запись',
        errLoad: 'Не удалось загрузить уведомления',
        errUpdate: 'Не удалось обновить уведомление',
      }
    : {
        title: 'Inbox',
        unreadTab: 'Unread',
        allTab: 'All',
        markAll: 'Mark all read',
        markRead: 'Mark as read',
        emptyUnread: 'No unread notifications',
        emptyAll: 'No notifications yet',
        emptyHint: 'Mentions, comment replies, and sections shared with you appear here',
        someone: 'Someone',
        mention: (actor, title) => `${actor} mentioned you${title ? ` in "${title}"` : ''}`,
        reply: (actor, title) => `${actor} commented${title ? ` in "${title}"` : ''}`,
        folderShared: (actor, folder) => `${actor} shared section "${folder}"`,
        noteShared: (actor, title) => `${actor} shared note "${title}"`,
        permRead: 'Read only',
        permComment: 'Can comment',
        permWrite: 'Can edit',
        errLoad: 'Failed to load notifications',
        errUpdate: 'Failed to update notification',
      };

  function permLabel(code) {
    if (code === 'write') return labels.permWrite;
    if (code === 'comment') return labels.permComment;
    if (code === 'read') return labels.permRead;
    return '';
  }

  function describe(item) {
    const actor = item.actorEmail || labels.someone;
    if (item.kind === 'mention') return labels.mention(actor, item.noteTitle);
    if (item.kind === 'comment_reply') return labels.reply(actor, item.noteTitle);
    if (item.kind === 'folder_shared') return labels.folderShared(actor, item.folderPath);
    if (item.kind === 'note_shared') return labels.noteShared(actor, item.noteTitle);
    return actor;
  }

  function excerptOf(item) {
    if (item.kind === 'folder_shared' || item.kind === 'note_shared') {
      return permLabel(item.excerpt);
    }
    return item.excerpt || '';
  }

  function targetUrlFor(item) {
    const withComments = item.kind === 'mention' || item.kind === 'comment_reply';
    if (item.noteShareId) {
      return `/shared/note/${encodeURIComponent(item.noteShareId)}${withComments ? '?comments=1' : ''}`;
    }
    if (item.shareId && item.noteId) {
      return `/shared/${encodeURIComponent(item.shareId)}/${encodeURIComponent(item.noteId)}${withComments ? '?comments=1' : ''}`;
    }
    if (item.shareId) {
      return `/shared/${encodeURIComponent(item.shareId)}`;
    }
    if (item.noteId) {
      return `/notes/${encodeURIComponent(item.noteId)}${withComments ? '?comments=1' : ''}`;
    }
    return '/shared';
  }

  $: allItems = $cloudNotifications || [];
  $: unreadItems = allItems.filter((n) => !n.readAt);
  $: visibleItems = filter === 'unread' ? unreadItems : allItems;

  let readyDispatched = false;
  function emitReady() {
    if (readyDispatched) return;
    readyDispatched = true;
    dispatch('ready');
  }

  async function reload() {
    if ($cloudUnreadCount === 0 && allItems.length > 0 && filter === 'unread') {
      filter = 'all';
    }
    loading = !$cloudNotificationsLoaded && allItems.length === 0;
    error = '';
    try {
      const data = await refreshCloudNotifications({ limit: 100, throwOnError: true });
      if ((data?.unreadCount || 0) === 0 && filter === 'unread' && (data?.notifications?.length || 0) > 0) {
        filter = 'all';
      }
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errLoad;
    } finally {
      loading = false;
      emitReady();
    }
  }

  async function openNotification(item) {
    error = '';
    try {
      if (!item.readAt) await markCloudNotificationRead(item.id);
    } catch {
      /* navigate even if mark-read fails transiently */
    }
    dispatch('openTarget', { url: targetUrlFor(item), item });
    navigate(targetUrlFor(item));
  }

  async function markOneRead(item) {
    if (busy || item.readAt) return;
    busy = true;
    error = '';
    try {
      await markCloudNotificationRead(item.id);
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errUpdate;
    } finally {
      busy = false;
    }
  }

  async function markAllRead() {
    if (busy || $cloudUnreadCount === 0) return;
    busy = true;
    error = '';
    try {
      await markAllCloudNotificationsRead();
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errUpdate;
    } finally {
      busy = false;
    }
  }

  let isPhone = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? Boolean(window.matchMedia('(max-width: 639px)')?.matches)
    : false;
  onMount(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(max-width: 639px)') : null;
    const syncPhone = () => { isPhone = Boolean(mq?.matches); };
    syncPhone();
    mq?.addEventListener?.('change', syncPhone);
    void reload();
    return () => { mq?.removeEventListener?.('change', syncPhone); };
  });
  function handleInboxTabKeydown(event) {
    const next = event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End';
    if (!next) return;
    event.preventDefault();
    if (event.key === 'Home') filter = 'unread';
    else if (event.key === 'End') filter = 'all';
    else filter = filter === 'unread' ? 'all' : 'unread';
    const targetId = filter === 'unread' ? 'inbox-tab-unread' : 'inbox-tab-all';
    event.currentTarget?.querySelector?.(`[data-testid="${targetId}"]`)?.focus?.();
  }
</script>

<div class="flex h-full w-full flex-col" data-testid="inbox-view">
  <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8">
    <div class="mx-auto flex w-full max-w-3xl flex-col gap-4">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h1 class="font-serif text-3xl font-bold tracking-tight text-[var(--text-primary)]">
      {labels.title}
    </h1>
    <div class="ml-auto flex flex-wrap items-center justify-end gap-2">
      {#if $cloudUnreadCount > 0 && !isPhone}
        <Button variant="secondary" size="sm" disabled={busy} data-testid="inbox-mark-all-read" class="font-medium normal-case tracking-normal" on:click={markAllRead}>
          <CheckCheck size="14" strokeWidth="1.7" aria-hidden="true" />
          <span>{labels.markAll}</span>
        </Button>
      {/if}
      <div class="inline-flex items-center gap-1 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-1" role="tablist" aria-label={labels.title} tabindex="-1" on:keydown={handleInboxTabKeydown}>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'unread'}
          data-testid="inbox-tab-unread"
          class="inline-flex h-9 max-sm:min-h-11 items-center justify-center gap-1.5 rounded-ui px-3 text-xs font-medium normal-case tracking-normal transition sm:h-7 {filter === 'unread' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => { filter = 'unread'; }}
        >
          <span>{labels.unreadTab}</span>
          <span class="tabular-nums text-[var(--text-tertiary)]">{$cloudUnreadCount}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'all'}
          data-testid="inbox-tab-all"
          class="inline-flex h-9 max-sm:min-h-11 items-center justify-center gap-1.5 rounded-ui px-3 text-xs font-medium normal-case tracking-normal transition sm:h-7 {filter === 'all' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          on:click={() => { filter = 'all'; }}
        >
          <span>{labels.allTab}</span>
          <span class="tabular-nums text-[var(--text-tertiary)]">{allItems.length}</span>
        </button>
      </div>
    </div>
  </div>

  {#if error}
    <div role="alert" class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
      <span>{error}</span>
      <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => void reload()}>{$localizedText.cloud.retry}</Button>
    </div>
  {/if}

  {#if loading}
    <PageLoader />
  {:else if error && visibleItems.length === 0}
    <div></div>
  {:else if visibleItems.length === 0}
    <div class="flex flex-col items-center justify-center gap-2 py-8 text-center" data-testid="inbox-empty">
      <span class="inline-flex h-10 w-10 items-center justify-center rounded-ui bg-[var(--bg-secondary)] text-[var(--text-tertiary)]">
        <Bell size="20" strokeWidth="1.7" aria-hidden="true" />
      </span>
      <p class="text-sm font-medium text-[var(--text-secondary)]">
        {filter === 'unread' ? labels.emptyUnread : labels.emptyAll}
      </p>
      <p class="max-w-sm text-xs leading-relaxed text-[var(--text-tertiary)]">{labels.emptyHint}</p>
    </div>
  {:else}
    <div class="space-y-2">
      {#each visibleItems as item (item.id)}
        {@const avatarColor = collabColorFor(item.actorEmail || item.id)}
        {@const initial = collabDisplayName(item.actorEmail || '?').slice(0, 1).toUpperCase()}
        {@const snippet = excerptOf(item)}
        <div
          class="flex items-start gap-3 rounded-ui border border-[var(--border-subtle)] px-4 py-3 transition hover:bg-[var(--bg-secondary)] {item.readAt ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_25%,transparent)]' : 'bg-[var(--bg-primary)]'}"
          data-testid="inbox-item"
          data-unread={item.readAt ? 'false' : 'true'}
        >
          <span
            class="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-[var(--monos-avatar-ink)]"
            style="background: {avatarColor};"
            aria-hidden="true"
          >{initial}</span>
          <button
            type="button"
            class="min-w-0 flex-1 space-y-1 rounded-ui text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-secondary)]"
            on:click={() => openNotification(item)}
          >
            <div class="flex items-center gap-2">
              {#if !item.readAt}
                <span class="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--monos-cta)]" aria-hidden="true"></span>
              {/if}
              <p class="min-w-0 flex-1 text-sm {item.readAt ? 'font-normal text-[var(--text-secondary)]' : 'font-semibold text-[var(--text-primary)]'}">
                {describe(item)}
              </p>
            </div>
            {#if snippet}
              <p class="line-clamp-2 text-xs text-[var(--text-secondary)]">{snippet}</p>
            {/if}
            <p class="flex items-center gap-1.5 text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">
              {#if item.kind === 'folder_shared'}
                <Folder size="12" strokeWidth="1.7" aria-hidden="true" />
              {:else if item.kind === 'note_shared'}
                <FileText size="12" strokeWidth="1.7" aria-hidden="true" />
              {:else}
                <MessageSquare size="12" strokeWidth="1.7" aria-hidden="true" />
              {/if}
              <span>{interfaceDateTime(item.createdAt, $locale)}</span>
            </p>
          </button>
          {#if !item.readAt}
            <IconButton
              bare
              class="inline-flex h-8 w-8 max-sm:h-11 max-sm:w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
              label={labels.markRead}
              disabled={busy}
              on:click={() => markOneRead(item)}
            >
              <Check size="14" strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
    </div>
  </div>
  {#if $cloudUnreadCount > 0 && isPhone}
    <div class="safe-bottom-bar shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 pt-3">
      <div class="flex justify-end">
        <Button variant="secondary" size="lg" disabled={busy} data-testid="inbox-mark-all-read" class="w-full font-medium normal-case tracking-normal" on:click={markAllRead}>
          <CheckCheck size="16" strokeWidth="1.7" aria-hidden="true" />
          <span>{labels.markAll}</span>
        </Button>
      </div>
    </div>
  {/if}
</div>
