<script>
  import { createEventDispatcher, onDestroy, tick } from 'svelte';
  import { Button, IconButton, Spinner } from '@monos/ui';
  import { Check, CornerDownRight, MessageSquare, RotateCcw, Send, Trash2, X } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { collabColorFor, collabDisplayName } from '../lib/cloud/collab-identity.js';
  import { getViewCache, setViewCache } from '../lib/cloud/view-cache.js';
  import { cloudSession } from '../lib/cloud/session.js';
  import { locale, localizedText } from '../lib/strings.js';
  import { interfaceDateTime } from '../lib/date-format.js';
  import { scrollBehavior } from '../lib/motion.js';
  import { shortcutLabel } from '../lib/shortcut-label.js';

  export let noteId = '';
  export let shareId = '';
  export let noteShareId = '';
  export let canWrite = true;
  export let selectedQuote = '';
  export let highlightCommentId = '';
  export let refreshTick = 0;
  export let onClose = () => {};

  const dispatch = createEventDispatcher();

  let loading = true;
  let loadSeq = 0;
  let highlightTimer = null;
  let refreshDebounceTimer = null;
  let lastManualLoadAt = 0;
  let lastSeenRefreshTick = 0;
  let comments = [];
  let collaborators = [];
  let serverCanWrite = true;
  let error = '';
  let filter = 'open';

  onDestroy(() => {
    if (highlightTimer) clearTimeout(highlightTimer);
    if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
  });

  let draftBody = '';
  let draftQuote = '';
  let composerEl = null;
  let lastSelectedQuote = '';
  let replyToId = '';
  let replyBody = '';
  let busy = false;

  $: isRu = $locale === 'ru';
  $: labels = isRu
    ? {
        title: 'Комментарии',
        openTab: 'Открытые',
        resolvedTab: 'Решённые',
        empty: 'Комментариев пока нет',
        emptyResolved: 'Решённых комментариев нет',
        emptyHint: 'Напишите комментарий ниже или выделите фрагмент заметки',
        placeholder: 'Добавить комментарий (можно @email)',
        replyPlaceholder: 'Ответить',
        reply: 'Ответить',
        cancel: 'Отмена',
        resolve: 'Решить',
        reopen: 'Открыть снова',
        delete: 'Удалить',
        send: 'Отправить',
        sendShortcut: shortcutLabel('Ctrl+Enter'),
        close: 'Закрыть',
        clearQuote: 'Убрать цитату',
        mentions: 'Упомянуть',
        jumpToQuote: 'Найти в заметке',
        errLoad: 'Не удалось загрузить комментарии',
        errPost: 'Не удалось отправить комментарий',
        errReply: 'Не удалось отправить ответ',
        errUpdate: 'Не удалось обновить комментарий',
        errDelete: 'Не удалось удалить комментарий',
      }
    : {
        title: 'Comments',
        openTab: 'Open',
        resolvedTab: 'Resolved',
        empty: 'No comments yet',
        emptyResolved: 'No resolved comments',
        emptyHint: 'Write a comment below or highlight text in the note',
        placeholder: 'Add a comment (supports @email)',
        replyPlaceholder: 'Write a reply',
        reply: 'Reply',
        cancel: 'Cancel',
        resolve: 'Resolve',
        reopen: 'Reopen',
        delete: 'Delete',
        send: 'Send',
        sendShortcut: shortcutLabel('Ctrl+Enter'),
        close: 'Close',
        clearQuote: 'Clear quote',
        mentions: 'Mention',
        jumpToQuote: 'Find in note',
        errLoad: 'Failed to load comments',
        errPost: 'Failed to post comment',
        errReply: 'Failed to reply',
        errUpdate: 'Failed to update comment',
        errDelete: 'Failed to delete comment',
      };

  $: effectiveCanWrite = Boolean(canWrite && serverCanWrite);
  $: myUserId = $cloudSession.user?.id || '';
  $: isOwner = !shareId && !noteShareId;

  $: if (selectedQuote && selectedQuote !== lastSelectedQuote) {
    lastSelectedQuote = selectedQuote;
    draftQuote = String(selectedQuote).trim().slice(0, 500);
    void tick().then(() => composerEl?.focus?.());
  } else if (!selectedQuote) {
    lastSelectedQuote = '';
  }

  $: if (highlightCommentId && !loading && comments.length > 0) {
    const target = comments.find((c) => c.id === highlightCommentId);
    if (target) filter = target.resolvedAt ? 'resolved' : 'open';
    if (typeof document !== 'undefined') {
      if (highlightTimer) clearTimeout(highlightTimer);
      const targetId = highlightCommentId;
      highlightTimer = setTimeout(() => {
        highlightTimer = null;
        document.querySelector(`[data-comment-id="${CSS.escape ? CSS.escape(targetId) : targetId}"]`)?.scrollIntoView?.({ block: 'nearest', behavior: scrollBehavior() });
      }, 40);
    }
  }

  function endpointBase(id, shId, nShId) {
    if (nShId) return `/api/cloud/shared-notes/${encodeURIComponent(nShId)}/comments`;
    return shId
      ? `/api/cloud/shared/${encodeURIComponent(shId)}/notes/${encodeURIComponent(id)}/comments`
      : `/api/cloud/notes/${encodeURIComponent(id)}/comments`;
  }

  async function loadComments(id, shId, nShId, { manual = false } = {}) {
    const seq = ++loadSeq;
    if (!id && !nShId) {
      comments = [];
      collaborators = [];
      loading = false;
      return;
    }
    const cacheKey = `comments:${id}|${shId}|${nShId}`;
    const cached = getViewCache(cacheKey);
    if (cached && comments.length === 0) {
      comments = cached.comments;
      collaborators = cached.collaborators;
      serverCanWrite = cached.serverCanWrite;
      loading = false;
    } else {
      loading = comments.length === 0;
    }
    error = '';
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      const data = await runtime.adapter.cloudGet(endpointBase(id, shId, nShId));
      if (seq !== loadSeq) return;
      comments = Array.isArray(data?.comments) ? data.comments : [];
      collaborators = Array.isArray(data?.collaborators) ? data.collaborators : [];
      serverCanWrite = data?.canWrite !== false;
      setViewCache(cacheKey, { comments, collaborators, serverCanWrite });
      if (manual) lastManualLoadAt = Date.now();
      const openList = comments.filter((c) => !c.parentId && !c.resolvedAt);
      dispatch('count', openList.length);
      dispatch('quotes', openList.filter((c) => c.quote).map((c) => ({ id: c.id, quote: c.quote })));
    } catch (err) {
      if (seq === loadSeq) error = err?.body?.detail || err?.message || labels.errLoad;
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  let lastTargetKey = '';
  $: {
    const key = `${noteId}|${shareId}|${noteShareId}`;
    if (key !== lastTargetKey) {
      lastTargetKey = key;
      const cached = getViewCache(`comments:${key}`);
      comments = cached ? cached.comments : [];
      collaborators = cached ? cached.collaborators : [];
      serverCanWrite = cached ? cached.serverCanWrite : true;
      draftBody = '';
      draftQuote = selectedQuote ? String(selectedQuote).trim().slice(0, 500) : '';
      replyToId = '';
      replyBody = '';
      filter = 'open';
      error = '';
      lastSeenRefreshTick = refreshTick;
      void loadComments(noteId, shareId, noteShareId);
    }
  }
  $: if (refreshTick !== lastSeenRefreshTick) {
    lastSeenRefreshTick = refreshTick;
    if (Date.now() - lastManualLoadAt >= 300) {
      if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
      refreshDebounceTimer = setTimeout(() => {
        refreshDebounceTimer = null;
        void loadComments(noteId, shareId, noteShareId);
      }, 200);
    }
  }

  $: rootComments = comments.filter((c) => !c.parentId);
  $: repliesByParent = comments.reduce((acc, c) => {
    if (!c.parentId) return acc;
    if (!acc[c.parentId]) acc[c.parentId] = [];
    acc[c.parentId].push(c);
    return acc;
  }, {});
  $: openRoots = rootComments.filter((c) => !c.resolvedAt);
  $: resolvedRoots = rootComments.filter((c) => Boolean(c.resolvedAt));
  $: visibleRoots = filter === 'resolved' ? resolvedRoots : openRoots;

  $: mentionQuery = (() => {
    const m = /(?:^|\s)@([^\s@]*)$/.exec(draftBody);
    return m ? m[1].toLowerCase() : null;
  })();
  $: mentionSuggestions = mentionQuery === null
    ? []
    : collaborators.filter((c) => c.email && c.email.toLowerCase().includes(mentionQuery)).slice(0, 5);

  function insertMention(email) {
    draftBody = draftBody.replace(/(^|\s)@([^\s@]*)$/, `$1@${email} `);
  }

  async function submitRoot() {
    const body = draftBody.trim();
    if (!body || (!noteId && !noteShareId) || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPost(endpointBase(noteId, shareId, noteShareId), {
        body,
        quote: draftQuote,
      });
      draftBody = '';
      draftQuote = '';
      filter = 'open';
      await loadComments(noteId, shareId, noteShareId, { manual: true });
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errPost;
    } finally {
      busy = false;
    }
  }

  async function submitReply(parentId) {
    const body = replyBody.trim();
    if (!body || (!noteId && !noteShareId) || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPost(endpointBase(noteId, shareId, noteShareId), {
        body,
        parentId,
      });
      replyBody = '';
      replyToId = '';
      await loadComments(noteId, shareId, noteShareId, { manual: true });
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errReply;
    } finally {
      busy = false;
    }
  }

  async function toggleResolved(comment) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPatch(`${endpointBase(noteId, shareId, noteShareId)}/${encodeURIComponent(comment.id)}`, {
        resolved: !comment.resolvedAt,
      });
      await loadComments(noteId, shareId, noteShareId, { manual: true });
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errUpdate;
    } finally {
      busy = false;
    }
  }

  async function removeComment(comment) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`${endpointBase(noteId, shareId, noteShareId)}/${encodeURIComponent(comment.id)}`);
      await loadComments(noteId, shareId, noteShareId, { manual: true });
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errDelete;
    } finally {
      busy = false;
    }
  }

  function shortTime(ts) {
    if (!ts) return '';
    return interfaceDateTime(ts, $locale);
  }
  function closePanel() {
    onClose();
    if (typeof document !== 'undefined') {
      void tick().then(() => document.querySelector('[data-testid="comments-toggle"]')?.focus?.());
    }
  }
  function handleKeydown(event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]')) return;
    if (replyToId) {
      event.preventDefault();
      event.stopPropagation();
      replyToId = '';
      replyBody = '';
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    closePanel();
  }
  function openReply(commentId) {
    replyToId = commentId;
    replyBody = '';
    if (typeof document !== 'undefined') {
      void tick().then(() => {
        const selector = `[data-comment-reply-form="${CSS.escape ? CSS.escape(commentId) : commentId}"]`;
        const form = document.querySelector(selector);
        form?.scrollIntoView?.({ block: 'nearest', behavior: scrollBehavior() });
        form?.querySelector?.('input')?.focus?.();
      });
    }
  }
  function jumpToQuote(quote, commentId = '') {
    if (commentId && typeof document !== 'undefined') {
      const target = document.querySelector(`.monos-comment-highlight[data-comment-id="${CSS.escape ? CSS.escape(commentId) : commentId}"]`);
      if (target) {
        target.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
        if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)')?.matches) onClose();
        return;
      }
    }
    dispatch('jumpQuote', quote);
    if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)')?.matches) {
      onClose();
    }
  }
</script>

<svelte:window on:keydown={handleKeydown} />
<aside
  class="flex h-full w-80 max-w-full shrink-0 flex-col border-l border-[var(--monos-hairline)] bg-[var(--bg-primary)] max-md:fixed max-md:inset-0 max-md:z-50 max-md:w-full max-md:border-l-0 max-md:pt-[var(--safe-top)] max-md:pb-[var(--safe-bottom)]"
  data-testid="comments-panel"
  aria-label={labels.title}
>
  <div class="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--monos-hairline)] px-4">
    <h2 class="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
      <MessageSquare size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
      <span>{labels.title}</span>
      {#if openRoots.length > 0}
        <span class="rounded-ui bg-[var(--bg-secondary)] px-1.5 py-0.5 text-[length:var(--text-whisper)] font-medium tabular-nums text-[var(--text-secondary)]">{openRoots.length}</span>
      {/if}
    </h2>
    <IconButton bare class="inline-flex h-11 w-11 items-center justify-center rounded-ui text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] sm:h-8 sm:w-8" label={labels.close} on:click={closePanel}>
      <X size="16" strokeWidth="1.7" aria-hidden="true" />
    </IconButton>
  </div>

  <div class="shrink-0 border-b border-[var(--monos-hairline)] px-4 py-2.5">
    <div class="grid grid-cols-2 gap-1 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-1" role="tablist">
      <button
        type="button"
        role="tab"
        aria-selected={filter === 'open'}
        class="inline-flex h-9 items-center justify-center gap-1.5 rounded-ui px-2 text-xs font-medium normal-case tracking-normal transition sm:h-7 {filter === 'open' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        on:click={() => { filter = 'open'; }}
      >
        <span>{labels.openTab}</span>
        <span class="tabular-nums text-[var(--text-tertiary)]">{openRoots.length}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={filter === 'resolved'}
        class="inline-flex h-9 items-center justify-center gap-1.5 rounded-ui px-2 text-xs font-medium normal-case tracking-normal transition sm:h-7 {filter === 'resolved' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        on:click={() => { filter = 'resolved'; }}
      >
        <span>{labels.resolvedTab}</span>
        <span class="tabular-nums text-[var(--text-tertiary)]">{resolvedRoots.length}</span>
      </button>
    </div>
  </div>

  {#if error}
    <div role="alert" class="mx-4 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
      <span>{error}</span>
      <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => void loadComments(noteId, shareId, noteShareId, { manual: true })}>{$localizedText.cloud.retry}</Button>
    </div>
  {/if}

  <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
    {#if loading}
      <div class="flex justify-center py-8"><Spinner size="sm" /></div>
    {:else if error && visibleRoots.length === 0}
      <div></div>
    {:else if visibleRoots.length === 0}
      <div class="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center">
        <span class="inline-flex h-10 w-10 items-center justify-center rounded-ui bg-[var(--bg-secondary)] text-[var(--text-tertiary)]">
          <MessageSquare size="20" strokeWidth="1.7" aria-hidden="true" />
        </span>
        <p class="text-sm font-medium text-[var(--text-secondary)]">{filter === 'resolved' ? labels.emptyResolved : labels.empty}</p>
        {#if filter === 'open'}
          <p class="max-w-xs text-xs leading-relaxed text-[var(--text-tertiary)]">{labels.emptyHint}</p>
        {/if}
      </div>
    {:else}
      {#each visibleRoots as comment (comment.id)}
        {@const authorColor = collabColorFor(comment.authorEmail || comment.id)}
        {@const authorName = collabDisplayName(comment.authorEmail || '?')}
        {@const threadReplies = repliesByParent[comment.id] || []}
        <div
          class="space-y-3 rounded-ui border p-3 transition [box-shadow:var(--monos-card-shadow)] {highlightCommentId === comment.id ? 'border-[var(--monos-cta)] bg-[color-mix(in_srgb,var(--monos-cta)_8%,var(--monos-card-bg))]' : 'border-[var(--monos-card-border)] bg-[var(--monos-card-bg)]'}"
          data-testid="comment-thread"
          data-comment-id={comment.id}
        >
          <div class="flex items-center gap-2.5">
            <span
              class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-[var(--monos-avatar-ink)]"
              style="background: {authorColor};"
              aria-hidden="true"
            >{authorName.slice(0, 1).toUpperCase()}</span>
            <div class="min-w-0 flex-1">
              <p class="truncate text-xs font-semibold text-[var(--text-primary)]" title={comment.authorEmail}>{authorName}</p>
              <p class="text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{shortTime(comment.createdAt)}</p>
            </div>
            <div class="flex shrink-0 items-center gap-0.5">
              {#if effectiveCanWrite || comment.authorUserId === myUserId || isOwner}
                <IconButton bare class="inline-flex h-11 w-11 items-center justify-center rounded-ui text-[var(--text-tertiary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] sm:h-7 sm:w-7" label={comment.resolvedAt ? labels.reopen : labels.resolve} on:click={() => toggleResolved(comment)}>
                  {#if comment.resolvedAt}
                    <RotateCcw size="14" strokeWidth="1.7" aria-hidden="true" />
                  {:else}
                    <Check size="14" strokeWidth="1.7" aria-hidden="true" />
                  {/if}
                </IconButton>
              {/if}
              {#if comment.authorUserId === myUserId || isOwner}
                <IconButton bare class="inline-flex h-11 w-11 items-center justify-center rounded-ui text-[var(--text-tertiary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--red-text)] sm:h-7 sm:w-7" label={labels.delete} on:click={() => removeComment(comment)}>
                  <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />
                </IconButton>
              {/if}
            </div>
          </div>

          {#if comment.quote}
            <button
              type="button"
              data-testid="comment-quote-jump"
              title={labels.jumpToQuote}
              class="block w-full rounded-ui border-l-2 border-[var(--monos-cta)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] px-2.5 py-1.5 text-left text-xs italic leading-relaxed text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
              on:click={() => jumpToQuote(comment.quote, comment.id)}
            >{comment.quote}</button>
          {/if}

          <p class="whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--text-primary)]">{comment.body}</p>

          {#if threadReplies.length > 0}
            <div class="space-y-2.5 border-t border-[var(--border-subtle)] pt-2.5">
              {#each threadReplies as reply (reply.id)}
                {@const replyColor = collabColorFor(reply.authorEmail || reply.id)}
                {@const replyName = collabDisplayName(reply.authorEmail || '?')}
                <div class="space-y-1.5 border-l-2 border-[var(--border-subtle)] pl-2.5">
                  <div class="flex items-center gap-2">
                    <span
                      class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[length:var(--text-whisper)] font-semibold text-[var(--monos-avatar-ink)]"
                      style="background: {replyColor};"
                      aria-hidden="true"
                    >{replyName.slice(0, 1).toUpperCase()}</span>
                    <div class="min-w-0 flex-1">
                      <span class="block truncate text-xs font-semibold text-[var(--text-primary)]" title={reply.authorEmail}>{replyName}</span>
                      <span class="block text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{shortTime(reply.createdAt)}</span>
                    </div>
                    {#if reply.authorUserId === myUserId || isOwner}
                      <button type="button" class="inline-flex h-11 w-11 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--red-text)]" aria-label={labels.delete} on:click={() => removeComment(reply)}>
                        <Trash2 size="12" strokeWidth="1.7" aria-hidden="true" />
                      </button>
                    {/if}
                  </div>
                  <p class="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--text-secondary)]">{reply.body}</p>
                </div>
              {/each}
            </div>
          {/if}

          {#if effectiveCanWrite}
            {#if replyToId === comment.id}
              <form class="space-y-2 border-t border-[var(--border-subtle)] pt-2.5" data-comment-reply-form={comment.id} on:submit|preventDefault={() => submitReply(comment.id)}>
                <input
                  type="text"
                  bind:value={replyBody}
                  placeholder={labels.replyPlaceholder}
                  class="h-9 w-full rounded-ui border border-[var(--monos-card-border)] bg-[var(--bg-primary)] px-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none transition focus:border-[var(--text-primary)] sm:h-8"
                />
                <div class="flex items-center justify-end gap-1.5">
                  <Button variant="quiet" size="sm" type="button" class="font-medium normal-case tracking-normal" on:click={() => { replyToId = ''; replyBody = ''; }}>{labels.cancel}</Button>
                  <Button variant="primary" size="sm" type="submit" disabled={busy || !replyBody.trim()} class="monos-cta font-medium normal-case tracking-normal">{labels.send}</Button>
                </div>
              </form>
            {:else}
              <div class="flex justify-end border-t border-[var(--border-subtle)] pt-1.5">
                <button type="button" class="inline-flex h-9 items-center gap-1.5 rounded-ui px-2 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] sm:h-7" on:click={() => openReply(comment.id)}>
                  <CornerDownRight size="14" strokeWidth="1.7" aria-hidden="true" />
                  <span>{labels.reply}</span>
                </button>
              </div>
            {/if}
          {/if}
        </div>
      {/each}
    {/if}
  </div>

  {#if effectiveCanWrite}
    <form class="shrink-0 space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3" on:submit|preventDefault={submitRoot}>
      {#if draftQuote}
        <div class="flex items-start justify-between gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-2.5 py-1.5 text-xs italic text-[var(--text-secondary)]">
          <span class="line-clamp-2">{draftQuote}</span>
          <button type="button" class="inline-flex h-11 w-11 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-ui text-[var(--text-tertiary)] hover:text-[var(--text-primary)]" aria-label={labels.clearQuote} on:click={() => { draftQuote = ''; }}>
            <X size="12" strokeWidth="1.7" aria-hidden="true" />
          </button>
        </div>
      {/if}
      {#if mentionSuggestions.length > 0}
        <div class="flex flex-wrap gap-1">
          {#each mentionSuggestions as person (person.userId)}
            <button type="button" class="min-h-10 sm:min-h-0 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-2.5 sm:px-2 py-1 sm:py-0.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-primary)]" on:click={() => insertMention(person.email)}>
              @{person.email}
            </button>
          {/each}
        </div>
      {/if}
      <div class="rounded-ui border border-[var(--monos-card-border)] bg-[var(--monos-card-bg)] p-2.5 transition focus-within:border-[var(--text-primary)] [box-shadow:var(--monos-card-shadow)]">
        <textarea
          bind:this={composerEl}
          rows="2"
          bind:value={draftBody}
          placeholder={labels.placeholder}
          on:keydown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && draftBody.trim() && !busy) {
              e.preventDefault();
              submitRoot();
            }
          }}
          class="block min-h-[3.5rem] w-full resize-none border-0 bg-transparent px-1 py-0.5 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none"
        ></textarea>
        <div class="mt-2 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
          <span class="hidden text-[length:var(--text-whisper)] text-[var(--text-tertiary)] sm:inline">{labels.sendShortcut}</span>
          <Button variant="primary" size="sm" type="submit" disabled={busy || !draftBody.trim()} class="monos-cta ml-auto h-9 shrink-0 px-3 font-medium normal-case tracking-normal sm:h-8">
            <Send size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{labels.send}</span>
          </Button>
        </div>
      </div>
    </form>
  {/if}
</aside>
