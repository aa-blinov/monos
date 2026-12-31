<script>
  import { createEventDispatcher } from 'svelte';
  import { Button, FieldControl, IconButton, Spinner } from '@monos/ui';
  import { Check, MessageSquare, RotateCcw, Send, Trash2, X } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { cloudSession } from '../lib/cloud/session.js';
  import { locale } from '../lib/strings.js';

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
  let comments = [];
  let collaborators = [];
  let serverCanWrite = true;
  let error = '';
  let filter = 'open';

  let draftBody = '';
  let draftQuote = '';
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
        placeholder: 'Добавить комментарий (можно @email)',
        replyPlaceholder: 'Ответить',
        reply: 'Ответить',
        resolve: 'Решить',
        reopen: 'Открыть снова',
        delete: 'Удалить',
        send: 'Отправить',
        close: 'Закрыть',
        clearQuote: 'Убрать цитату',
        mentions: 'Упомянуть',
        jumpToQuote: 'Найти в заметке',
      }
    : {
        title: 'Comments',
        openTab: 'Open',
        resolvedTab: 'Resolved',
        empty: 'No comments yet',
        emptyResolved: 'No resolved comments',
        placeholder: 'Add a comment (supports @email)',
        replyPlaceholder: 'Write a reply',
        reply: 'Reply',
        resolve: 'Resolve',
        reopen: 'Reopen',
        delete: 'Delete',
        send: 'Send',
        close: 'Close',
        clearQuote: 'Clear quote',
        mentions: 'Mention',
        jumpToQuote: 'Find in note',
      };

  $: effectiveCanWrite = Boolean(canWrite && serverCanWrite);
  $: myUserId = $cloudSession.user?.id || '';
  $: isOwner = !shareId && !noteShareId;

  $: if (selectedQuote) {
    draftQuote = String(selectedQuote).trim().slice(0, 500);
  }

  $: if (highlightCommentId) {
    const target = comments.find((c) => c.id === highlightCommentId);
    if (target) filter = target.resolvedAt ? 'resolved' : 'open';
    if (typeof document !== 'undefined') {
      setTimeout(() => {
        document.querySelector(`[data-comment-id="${CSS.escape ? CSS.escape(highlightCommentId) : highlightCommentId}"]`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      }, 40);
    }
  }

  function endpointBase(id, shId, nShId) {
    if (nShId) return `/api/cloud/shared-notes/${encodeURIComponent(nShId)}/comments`;
    return shId
      ? `/api/cloud/shared/${encodeURIComponent(shId)}/notes/${encodeURIComponent(id)}/comments`
      : `/api/cloud/notes/${encodeURIComponent(id)}/comments`;
  }

  async function loadComments(id, shId, nShId, _tick) {
    const seq = ++loadSeq;
    if (!id && !nShId) {
      comments = [];
      collaborators = [];
      loading = false;
      return;
    }
    loading = comments.length === 0;
    error = '';
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      const data = await runtime.adapter.cloudGet(endpointBase(id, shId, nShId));
      if (seq !== loadSeq) return;
      comments = Array.isArray(data?.comments) ? data.comments : [];
      collaborators = Array.isArray(data?.collaborators) ? data.collaborators : [];
      serverCanWrite = data?.canWrite !== false;
      const openList = comments.filter((c) => !c.parentId && !c.resolvedAt);
      dispatch('count', openList.length);
      dispatch('quotes', openList.filter((c) => c.quote).map((c) => ({ id: c.id, quote: c.quote })));
    } catch (err) {
      if (seq === loadSeq) error = err?.body?.detail || err?.message || 'Failed to load comments';
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  $: void loadComments(noteId, shareId, noteShareId, refreshTick);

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
      await loadComments(noteId, shareId, noteShareId, refreshTick + 1);
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to post comment';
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
      await loadComments(noteId, shareId, noteShareId, refreshTick + 1);
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to reply';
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
      await loadComments(noteId, shareId, noteShareId, refreshTick + 1);
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to update comment';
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
      await loadComments(noteId, shareId, noteShareId, refreshTick + 1);
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to delete comment';
    } finally {
      busy = false;
    }
  }

  function shortTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString(isRu ? 'ru-RU' : 'en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  }
  function jumpToQuote(quote) {
    dispatch('jumpQuote', quote);
    if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)')?.matches) {
      onClose();
    }
  }
</script>

<aside
  class="flex h-full w-80 max-w-full shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-primary)] max-md:fixed max-md:inset-0 max-md:z-50 max-md:w-full max-md:border-l-0 max-md:pt-[var(--safe-top)] max-md:pb-[var(--safe-bottom)]"
  data-testid="comments-panel"
  aria-label={labels.title}
>
  <div class="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3">
    <h2 class="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
      <MessageSquare size="14" strokeWidth="1.7" aria-hidden="true" />
      <span>{labels.title}</span>
    </h2>
    <IconButton bare class="inline-flex h-10 w-10 items-center justify-center rounded-ui text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] sm:h-8 sm:w-8" label={labels.close} on:click={onClose}>
      <X size="16" strokeWidth="1.7" aria-hidden="true" />
    </IconButton>
  </div>

  <div class="shrink-0 border-b border-[var(--border-subtle)] px-3 py-2">
    <div class="grid grid-cols-2 gap-1 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-1" role="tablist">
      <button
        type="button"
        role="tab"
        aria-selected={filter === 'open'}
        class="inline-flex h-9 items-center justify-center rounded-ui px-2 text-xs font-medium normal-case tracking-normal transition sm:h-7 {filter === 'open' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        on:click={() => { filter = 'open'; }}
      >
        {labels.openTab} ({openRoots.length})
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={filter === 'resolved'}
        class="inline-flex h-9 items-center justify-center rounded-ui px-2 text-xs font-medium normal-case tracking-normal transition sm:h-7 {filter === 'resolved' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        on:click={() => { filter = 'resolved'; }}
      >
        {labels.resolvedTab} ({resolvedRoots.length})
      </button>
    </div>
  </div>

  {#if error}
    <p role="alert" class="mx-3 mt-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-2 py-1.5 text-xs text-[var(--red-text)]">{error}</p>
  {/if}

  <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
    {#if loading}
      <div class="flex justify-center py-6"><Spinner size="sm" /></div>
    {:else if visibleRoots.length === 0}
      <p class="py-6 text-center text-xs text-[var(--text-tertiary)]">{filter === 'resolved' ? labels.emptyResolved : labels.empty}</p>
    {:else}
      {#each visibleRoots as comment (comment.id)}
        <div
          class="space-y-2 rounded-ui border p-3 {highlightCommentId === comment.id ? 'border-[var(--monos-cta)] bg-[color-mix(in_srgb,var(--monos-cta)_8%,transparent)]' : 'border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_35%,transparent)]'}"
          data-testid="comment-thread"
          data-comment-id={comment.id}
        >
          {#if comment.quote}
            <button
              type="button"
              data-testid="comment-quote-jump"
              title={labels.jumpToQuote}
              class="block w-full border-l-2 border-[var(--monos-cta)] pl-2 text-left text-xs italic text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
              on:click={() => jumpToQuote(comment.quote)}
            >{comment.quote}</button>
          {/if}
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="truncate text-xs font-medium text-[var(--text-primary)]">{comment.authorEmail}</p>
              <p class="text-[length:var(--text-whisper)] text-[var(--text-tertiary)]">{shortTime(comment.createdAt)}</p>
            </div>
            <div class="flex shrink-0 items-center gap-0.5">
              {#if effectiveCanWrite || comment.authorUserId === myUserId || isOwner}
                <IconButton bare class="inline-flex h-7 w-7 items-center justify-center rounded-ui text-[var(--text-tertiary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]" label={comment.resolvedAt ? labels.reopen : labels.resolve} on:click={() => toggleResolved(comment)}>
                  {#if comment.resolvedAt}
                    <RotateCcw size="14" strokeWidth="1.7" aria-hidden="true" />
                  {:else}
                    <Check size="14" strokeWidth="1.7" aria-hidden="true" />
                  {/if}
                </IconButton>
              {/if}
              {#if comment.authorUserId === myUserId || isOwner}
                <IconButton bare class="inline-flex h-7 w-7 items-center justify-center rounded-ui text-[var(--text-tertiary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--red-text)]" label={labels.delete} on:click={() => removeComment(comment)}>
                  <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />
                </IconButton>
              {/if}
            </div>
          </div>
          <p class="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--text-primary)]">{comment.body}</p>

          {#each repliesByParent[comment.id] || [] as reply (reply.id)}
            <div class="space-y-1 border-l-2 border-[var(--border-subtle)] pl-2">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate text-xs font-medium text-[var(--text-primary)]">{reply.authorEmail}</span>
                {#if reply.authorUserId === myUserId || isOwner}
                  <button type="button" class="text-[var(--text-tertiary)] hover:text-[var(--red-text)]" aria-label={labels.delete} on:click={() => removeComment(reply)}>
                    <Trash2 size="12" strokeWidth="1.7" aria-hidden="true" />
                  </button>
                {/if}
              </div>
              <p class="whitespace-pre-wrap break-words text-xs text-[var(--text-secondary)]">{reply.body}</p>
            </div>
          {/each}

          {#if effectiveCanWrite}
            {#if replyToId === comment.id}
              <form class="flex items-center gap-1.5 pt-1" on:submit|preventDefault={() => submitReply(comment.id)}>
                <div class="min-w-0 flex-1">
                  <FieldControl type="text" bind:value={replyBody} placeholder={labels.replyPlaceholder} class="h-8 text-xs" />
                </div>
                <Button variant="secondary" size="sm" type="submit" disabled={busy || !replyBody.trim()} class="h-8 shrink-0 px-2">{labels.send}</Button>
              </form>
            {:else}
              <div class="flex justify-end">
                <button type="button" class="inline-flex min-h-9 items-center px-2 text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)] sm:min-h-0 sm:px-0" on:click={() => { replyToId = comment.id; replyBody = ''; }}>
                  {labels.reply}
                </button>
              </div>
            {/if}
          {/if}
        </div>
      {/each}
    {/if}
  </div>

  {#if effectiveCanWrite}
    <form class="shrink-0 space-y-2 border-t border-[var(--border-subtle)] p-3" on:submit|preventDefault={submitRoot}>
      {#if draftQuote}
        <div class="flex items-start justify-between gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-2 py-1.5 text-xs italic text-[var(--text-secondary)]">
          <span class="line-clamp-2">{draftQuote}</span>
          <button type="button" class="shrink-0 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]" aria-label={labels.clearQuote} on:click={() => { draftQuote = ''; }}>
            <X size="12" strokeWidth="1.7" aria-hidden="true" />
          </button>
        </div>
      {/if}
      {#if mentionSuggestions.length > 0}
        <div class="flex flex-wrap gap-1">
          {#each mentionSuggestions as person (person.userId)}
            <button type="button" class="rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-2 py-0.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-primary)]" on:click={() => insertMention(person.email)}>
              @{person.email}
            </button>
          {/each}
        </div>
      {/if}
      <FieldControl
        as="textarea"
        variant="boxed"
        rows="2"
        bind:value={draftBody}
        placeholder={labels.placeholder}
        class="w-full resize-none text-xs"
      />
      <div class="flex justify-end">
        <Button variant="primary" size="sm" type="submit" disabled={busy || !draftBody.trim()} class="font-medium normal-case tracking-normal">
          <Send size="14" strokeWidth="1.7" aria-hidden="true" />
          <span>{labels.send}</span>
        </Button>
      </div>
    </form>
  {/if}
</aside>
