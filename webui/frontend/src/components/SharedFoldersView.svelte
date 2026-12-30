<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { Button, FieldControl, IconButton, Spinner } from '@monos/ui';
  import { ArrowLeft, Check, Copy, ExternalLink, Folder, Globe, Link2, Menu, MessageSquare, PanelLeft, Plus, Trash2, UserPlus, Users } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { cloudSession, invite } from '../lib/cloud/session.js';
  import { createCollabSession } from '../lib/cloud/collab.js';
  import { replaceFrontmatterBody, parseFrontmatter, upsertFrontmatter } from '../lib/frontmatter.js';
  import { navigate } from '../lib/router.js';
  import { locale, localizedText } from '../lib/strings.js';
  import { sidebarOpen, toggleSidebar } from '../lib/sidebar.js';
  import RichEditor from './RichEditor.svelte';
  import CollabPresenceBar from './CollabPresenceBar.svelte';
  import CloudSessionBar from './CloudSessionBar.svelte';
  import CommentsPanel from './CommentsPanel.svelte';

  export let routePath = '/shared';

  const dispatch = createEventDispatcher();

  let loading = true;
  let error = '';
  let status = '';
  let tab = 'collab';
  let outgoing = [];
  let incoming = [];
  let publicSections = [];
  let folders = [];

  let shareFolder = '';
  let shareEmail = '';
  let sharePermission = 'write';
  let inviteCandidateEmail = '';
  let inviting = false;
  let busy = false;

  let pubFolder = '';
  let pubTitle = '';
  let pubPassword = '';
  let pubDays = '';
  let pubAllowCopy = true;
  let copiedToken = '';
  let copiedNoteLink = false;

  let activeShare = null;
  let sharedNotes = [];
  let activeNote = null;
  let sharedTitle = '';
  let editContent = '';
  let savingNote = false;
  let newNoteTitle = '';
  let creatingNote = false;
  let sharedListOpen = typeof window !== 'undefined' ? window.innerWidth >= 1024 : true;

  let richEditor = null;
  let collabSession = null;
  let collabPeers = [];
  let collabStatus = '';
  let pendingSeedBody = null;
  let commentsOpen = false;
  let commentsCount = 0;
  let commentsRefreshTick = 0;
  let commentsQuote = '';
  let lastSyncedRoute = '';
  let routeSyncSeq = 0;

  $: isOwner = $cloudSession.user?.role === 'owner';
  $: isRu = $locale === 'ru';
  $: routeHasNote = Boolean(parseSharedRoute(routePath).noteId);
  $: sidebarToggleLabel = $sidebarOpen ? $localizedText.header.closeSidebar : $localizedText.header.openSidebar;
  const navButtonClass = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] lg:h-10 lg:w-10';
  $: labels = isRu
    ? {
        title: 'Общие папки и разделы',
        tabCollab: 'Совместный доступ',
        tabPublish: 'Публичные разделы',
        folder: 'Папка',
        email: 'Email пользователя',
        permission: 'Доступ',
        readOnly: 'Только чтение',
        readWrite: 'Чтение и запись',
        shareBtn: 'Поделиться',
        inviteFallback: (e) => `Пригласить ${e}`,
        invited: (e) => `Приглашение отправлено на ${e}`,
        outgoing: 'Я поделился',
        incoming: 'Доступные мне',
        empty: 'Пока нет общих папок',
        emptyNotes: 'В этой папке пока нет заметок',
        emptyPub: 'Опубликованных разделов пока нет',
        revoke: 'Отозвать',
        leave: 'Выйти',
        back: 'К папкам',
        notesList: 'Заметки раздела',
        save: 'Сохранить',
        saving: 'Сохранение…',
        saved: 'Сохранено',
        newNotePlaceholder: 'Новая заметка',
        newNoteBtn: 'Создать',
        comments: 'Комментарии',
        copyLink: 'Копировать ссылку',
        linkCopied: 'Ссылка скопирована',
        publishTitle: 'Заголовок раздела (необязательно)',
        publishPassword: 'Пароль (необязательно)',
        publishDays: 'Дней до истечения',
        publishAllowCopy: 'Разрешить копировать раздел в свой Monos',
        publishBtn: 'Опубликовать раздел',
        copy: 'Копировать',
        copied: 'Скопировано',
        open: 'Открыть',
        protected: 'Под паролем',
      }
    : {
        title: 'Shared and Published',
        tabCollab: 'Collaborators',
        tabPublish: 'Published sections',
        folder: 'Folder',
        email: 'User email',
        permission: 'Access',
        readOnly: 'Read only',
        readWrite: 'Read and write',
        shareBtn: 'Share folder',
        inviteFallback: (e) => `Invite ${e}`,
        invited: (e) => `Invitation sent to ${e}`,
        outgoing: 'Shared by me',
        incoming: 'Shared with me',
        empty: 'No shared folders yet',
        emptyNotes: 'No notes in this folder yet',
        emptyPub: 'No published sections yet',
        revoke: 'Revoke',
        leave: 'Leave',
        back: 'Back to folders',
        notesList: 'Section notes',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved',
        newNotePlaceholder: 'New note title',
        newNoteBtn: 'Create',
        comments: 'Comments',
        copyLink: 'Copy link',
        linkCopied: 'Link copied',
        publishTitle: 'Section title (optional)',
        publishPassword: 'Password (optional)',
        publishDays: 'Expires in days',
        publishAllowCopy: 'Allow visitors to copy into their Monos',
        publishBtn: 'Publish section',
        copy: 'Copy',
        copied: 'Copied',
        open: 'Open',
        protected: 'Password protected',
      };

  function parseSharedRoute(rawPath) {
    const clean = String(rawPath || '/shared').split(/[?#]/)[0].replace(/\/+$/, '');
    const parts = clean.split('/').filter(Boolean);
    if (parts[0] !== 'shared') return { shareId: '', noteId: '' };
    const safeDecode = (s) => {
      try { return decodeURIComponent(s || ''); } catch { return s || ''; }
    };
    return {
      shareId: safeDecode(parts[1]),
      noteId: safeDecode(parts[2]),
    };
  }

  function teardownCollab() {
    if (collabSession) {
      try {
        if (activeShare?.permission === 'write' && richEditor) {
          collabSession.flushCheckpoint(richEditor.getMarkdown?.());
        }
      } catch { /* ignore */ }
      collabSession.destroy();
      collabSession = null;
    }
    collabPeers = [];
    collabStatus = '';
    pendingSeedBody = null;
  }

  function applyRemoteTitle(nextTitle, nextVersion = null) {
    const clean = String(nextTitle || '').trim();
    if (!clean) return;
    sharedTitle = clean;
    if (activeNote) {
      activeNote = {
        ...activeNote,
        name: clean,
        ...(nextVersion ? { version: nextVersion } : {}),
      };
      sharedNotes = sharedNotes.map((n) => (n.id === activeNote.id ? { ...n, name: clean } : n));
    }
  }

  function startCollabForNote(share, note) {
    teardownCollab();
    if (!share?.id || !note?.id) return;
    collabSession = createCollabSession({
      shareId: share.id,
      noteId: note.id,
      user: $cloudSession.user,
      onSeed: (initialBody) => {
        if (richEditor?.seedMarkdown) {
          richEditor.seedMarkdown(initialBody, () => collabSession?.markSeeded());
        } else {
          pendingSeedBody = initialBody;
        }
      },
      onPeersChange: (peers) => { collabPeers = peers; },
      onStatusChange: (next) => { collabStatus = next; },
      onTitleChange: (msg) => { applyRemoteTitle(msg?.title, msg?.version); },
      onSaved: (msg) => {
        if (activeNote && msg?.version) {
          activeNote = { ...activeNote, version: msg.version };
        }
        status = labels.saved;
      },
      onCommentsChanged: () => { commentsRefreshTick += 1; },
      onError: (msg) => { error = msg?.detail || 'Collaboration save error'; },
    });
  }

  $: if (richEditor && pendingSeedBody !== null && collabSession) {
    const body = pendingSeedBody;
    pendingSeedBody = null;
    void tick().then(() => {
      richEditor?.seedMarkdown?.(body, () => collabSession?.markSeeded());
    });
  }

  function resolveSharedImageSrc(src) {
    if (!activeShare?.id || !src) return src;
    if (/^(?:https?:|data:|blob:)/i.test(src)) return src;
    const clean = String(src).replace(/^\.?\//, '');
    const noteDir = activeNote?.path && activeNote.path.includes('/')
      ? activeNote.path.slice(0, activeNote.path.lastIndexOf('/'))
      : activeShare.folderPath;
    const relPath = clean.startsWith('_attachments/') ? `${noteDir}/${clean}` : clean;
    return `/api/cloud/shared/${encodeURIComponent(activeShare.id)}/attachments/raw?path=${encodeURIComponent(relPath)}`;
  }

  async function handleSharedImageFile(file) {
    if (!activeShare?.id || !activeNote?.id || activeShare.permission !== 'write') return null;
    const runtime = getVaultRuntime();
    const fd = new FormData();
    fd.append('name', file.name);
    fd.append('file', file, file.name);
    const res = await runtime.adapter.cloudFetchRaw(
      `/api/cloud/shared/${encodeURIComponent(activeShare.id)}/attachments?noteId=${encodeURIComponent(activeNote.id)}`,
      { method: 'POST', body: fd },
    );
    if (!res.ok) return null;
    const data = await res.json();
    return { name: data.name, relativePath: `_attachments/${encodeURIComponent(data.name).replace(/\(/g, '%28').replace(/\)/g, '%29')}` };
  }

  function stemOf(p) {
    return String(p || '').split('/').pop().replace(/\.md$/i, '');
  }

  function handleSharedWikiLink(event) {
    const detail = event?.detail || {};
    const candidates = [detail.target, detail.name, stemOf(detail.path)]
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean);
    if (candidates.length === 0 || !activeShare?.id) return;
    const target = sharedNotes.find((n) => {
      const nName = String(n.name || '').trim().toLowerCase();
      const nStem = stemOf(n.path).toLowerCase();
      return candidates.some((c) => c === nName || c === nStem);
    });
    if (target) {
      navigate(`/shared/${encodeURIComponent(activeShare.id)}/${encodeURIComponent(target.id)}`);
    }
  }

  async function loadAll() {
    loading = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      const [shares, pub, dirs] = await Promise.all([
        runtime.adapter.cloudGet('/api/cloud/shares/folders'),
        runtime.adapter.cloudGet('/api/cloud/shares/public-folders'),
        runtime.adapter.cloudGet('/api/cloud/directories'),
      ]);
      outgoing = shares?.outgoing || [];
      incoming = shares?.incoming || [];
      publicSections = pub?.shares || [];
      folders = (Array.isArray(dirs) ? dirs : []).map((d) => String(d).replace(/^notes\/?/, '')).filter(Boolean);
      const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const paramFolder = params?.get('folder') || '';
      if (params?.get('tab') === 'publish') tab = 'publish';
      if (paramFolder && folders.includes(paramFolder)) {
        shareFolder = paramFolder;
        pubFolder = paramFolder;
      } else {
        if (!shareFolder && folders.length) shareFolder = folders[0];
        if (!pubFolder && folders.length) pubFolder = folders[0];
      }
    } catch (err) {
      error = err?.message || 'Failed to load shared folders';
    } finally {
      loading = false;
    }
  }

  async function syncFromRoute(rawPath) {
    const seq = ++routeSyncSeq;
    const { shareId, noteId } = parseSharedRoute(rawPath);
    if (!shareId) {
      teardownCollab();
      activeShare = null;
      sharedNotes = [];
      activeNote = null;
      sharedTitle = '';
      commentsOpen = false;
      return;
    }
    error = '';
    try {
      const runtime = getVaultRuntime();
      if (!activeShare || activeShare.id !== shareId || sharedNotes.length === 0) {
        const data = await runtime.adapter.cloudGet(`/api/cloud/shared/${encodeURIComponent(shareId)}/notes`);
        if (seq !== routeSyncSeq) return;
        activeShare = data.share;
        sharedNotes = data.notes || [];
      }
      if (!noteId) {
        teardownCollab();
        activeNote = null;
        sharedTitle = '';
        commentsOpen = false;
        return;
      }
      if (activeNote?.id === noteId && collabSession) return;
      status = '';
      const noteData = await runtime.adapter.cloudGet(`/api/cloud/shared/${encodeURIComponent(shareId)}/notes/${encodeURIComponent(noteId)}`);
      if (seq !== routeSyncSeq) return;
      activeNote = noteData.note;
      sharedTitle = noteData.note.name || stemOf(noteData.note.path);
      editContent = noteData.note.content || '';
      commentsCount = Number(noteData.note?.openCommentsCount || 0);
      startCollabForNote(activeShare, activeNote);
    } catch (err) {
      if (seq === routeSyncSeq) {
        error = err?.body?.detail || err?.message || 'Failed to open shared item';
      }
    }
  }

  $: if (!loading && routePath !== lastSyncedRoute) {
    lastSyncedRoute = routePath;
    void syncFromRoute(routePath);
  }

  async function createShare() {
    const email = shareEmail.trim();
    if (!shareFolder || !email || busy) return;
    busy = true;
    error = '';
    status = '';
    inviteCandidateEmail = '';
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPost('/api/cloud/shares/folders', {
        folderPath: shareFolder,
        email,
        permission: sharePermission,
      });
      shareEmail = '';
      await loadAll();
      dispatch('sharesChanged');
    } catch (err) {
      if (isOwner && (err?.status === 404 || err?.body?.code === 'user_not_found')) {
        inviteCandidateEmail = email;
      }
      error = err?.body?.detail || err?.message || 'Failed to share folder';
    } finally {
      busy = false;
    }
  }

  async function sendInviteFallback() {
    if (!inviteCandidateEmail || inviting) return;
    inviting = true;
    error = '';
    status = '';
    try {
      await invite(inviteCandidateEmail);
      status = labels.invited(inviteCandidateEmail);
      inviteCandidateEmail = '';
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to send invitation';
    } finally {
      inviting = false;
    }
  }

  async function removeShare(id) {
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/shares/folders/${encodeURIComponent(id)}`);
      if (activeShare?.id === id) {
        teardownCollab();
        navigate('/shared');
      }
      await loadAll();
      dispatch('sharesChanged');
    } catch (err) {
      error = err?.message || 'Failed to remove share';
    }
  }

  async function publishSection() {
    if (!pubFolder || busy) return;
    busy = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      const days = Number(pubDays);
      await runtime.adapter.cloudPost('/api/cloud/shares/public-folders', {
        folderPath: pubFolder,
        title: pubTitle.trim(),
        password: pubPassword || null,
        expiresInDays: Number.isFinite(days) && days > 0 ? days : null,
        allowCopy: pubAllowCopy,
      });
      pubTitle = '';
      pubPassword = '';
      pubDays = '';
      await loadAll();
      dispatch('sharesChanged');
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to publish section';
    } finally {
      busy = false;
    }
  }

  async function unpublishSection(folderPath) {
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/shares/public-folders?path=${encodeURIComponent(folderPath)}`);
      await loadAll();
      dispatch('sharesChanged');
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to revoke section';
    }
  }

  async function copyPublicUrl(url, token) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${url}`);
      copiedToken = token;
      setTimeout(() => { if (copiedToken === token) copiedToken = ''; }, 1800);
    } catch { /* ignore */ }
  }

  async function copyActiveNoteLink() {
    if (!activeShare?.id || !activeNote?.id) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/shared/${encodeURIComponent(activeShare.id)}/${encodeURIComponent(activeNote.id)}`);
      copiedNoteLink = true;
      setTimeout(() => { copiedNoteLink = false; }, 1800);
    } catch { /* ignore */ }
  }

  function openSharedFolder(share) {
    navigate(`/shared/${encodeURIComponent(share.id)}`);
  }

  function openSharedNote(noteSummary) {
    if (!activeShare?.id || !noteSummary?.id) return;
    navigate(`/shared/${encodeURIComponent(activeShare.id)}/${encodeURIComponent(noteSummary.id)}`);
  }

  async function createNoteInSharedFolder() {
    const title = newNoteTitle.trim();
    if (!title || !activeShare?.id || creatingNote) return;
    creatingNote = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      const res = await runtime.adapter.cloudPost(`/api/cloud/shared/${encodeURIComponent(activeShare.id)}/notes`, { title, content: '' });
      newNoteTitle = '';
      const data = await runtime.adapter.cloudGet(`/api/cloud/shared/${encodeURIComponent(activeShare.id)}/notes`);
      sharedNotes = data.notes || [];
      if (res?.note?.id) {
        navigate(`/shared/${encodeURIComponent(activeShare.id)}/${encodeURIComponent(res.note.id)}`);
      }
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to create note';
    } finally {
      creatingNote = false;
    }
  }

  async function commitSharedTitle() {
    if (!activeNote || activeShare?.permission !== 'write') return;
    const next = sharedTitle.trim();
    if (!next) {
      sharedTitle = activeNote.name || stemOf(activeNote.path);
      return;
    }
    if (next === activeNote.name) return;
    editContent = upsertFrontmatter(editContent, { ...parseFrontmatter(editContent), title: next });
    applyRemoteTitle(next);
    if (collabSession) {
      collabSession.sendTitle(next);
    } else {
      await saveSharedNoteFallback();
    }
  }

  async function saveSharedNoteFallback() {
    if (!activeNote || savingNote || activeShare?.permission !== 'write') return;
    savingNote = true;
    error = '';
    status = '';
    try {
      if (collabSession) {
        const md = richEditor?.getMarkdown?.() ?? editContent;
        collabSession.flushCheckpoint(md);
      } else {
        const runtime = getVaultRuntime();
        const res = await runtime.adapter.cloudPut(
          `/api/cloud/shared/${encodeURIComponent(activeShare.id)}/notes/${encodeURIComponent(activeNote.id)}`,
          { content: editContent, baseVersion: activeNote.version },
        );
        activeNote = res.note;
      }
      status = labels.saved;
    } catch (err) {
      error = err?.body?.detail || err?.message || 'Failed to save';
    } finally {
      savingNote = false;
    }
  }

  function closeActiveNote() {
    teardownCollab();
    if (activeShare?.id) navigate(`/shared/${encodeURIComponent(activeShare.id)}`);
    else navigate('/shared');
  }

  function handleKeydown(event) {
    if (!activeNote || activeShare?.permission !== 'write') return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && String(event.key || '').toLowerCase() === 's') {
      event.preventDefault();
      void saveSharedNoteFallback();
    }
  }

  onMount(() => {
    void loadAll().then(() => {
      lastSyncedRoute = routePath;
      void syncFromRoute(routePath);
    });
    const onCloudCommentsChanged = (event) => {
      if (!activeNote?.id || event?.detail?.noteId !== activeNote.id) return;
      commentsRefreshTick += 1;
      if (!commentsOpen && activeShare?.id) {
        const runtime = getVaultRuntime();
        void runtime.adapter.cloudGet(`/api/cloud/shared/${encodeURIComponent(activeShare.id)}/notes/${encodeURIComponent(activeNote.id)}/comments`)
          .then((data) => {
            const list = Array.isArray(data?.comments) ? data.comments : [];
            commentsCount = list.filter((c) => !c.parentId && !c.resolvedAt).length;
          })
          .catch(() => {});
      }
    };
    window.addEventListener('monos:cloud-comments-changed', onCloudCommentsChanged);
    return () => window.removeEventListener('monos:cloud-comments-changed', onCloudCommentsChanged);
  });
  onDestroy(() => { teardownCollab(); });
</script>

<svelte:window on:keydown={handleKeydown} />

<div class="mx-auto flex h-full w-full {activeNote || routeHasNote ? 'max-w-none gap-0 px-0 py-0' : 'max-w-4xl gap-4 px-4 py-6 lg:px-8'} flex-col overflow-hidden" data-testid="shared-folders-view">
  {#if (activeNote && activeShare) || routeHasNote}
    <header
      class="window-drag-bar window-top-row window-content-bar relative flex min-h-14 shrink-0 items-center gap-1 border-b border-[var(--monos-hairline)] bg-[var(--bg-primary)] sm:gap-2"
      data-sidebar-open={$sidebarOpen ? 'true' : 'false'}
    >
      <IconButton bare on:click={closeActiveNote} class={navButtonClass} label={labels.back}>
        <ArrowLeft class="h-5 w-5" strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
      <IconButton bare on:click={toggleSidebar} class={navButtonClass} label={sidebarToggleLabel}>
        <Menu class="h-5 w-5" strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
      {#if activeShare}
        <button
          type="button"
          class="hidden h-8 min-w-0 items-center gap-1.5 rounded-ui px-2 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] lg:inline-flex {sharedListOpen ? 'text-[var(--text-primary)]' : ''}"
          aria-pressed={sharedListOpen}
          title={labels.notesList}
          data-testid="shared-sidebar-toggle"
          on:click={() => { sharedListOpen = !sharedListOpen; }}
        >
          <PanelLeft size="14" strokeWidth="1.7" class="shrink-0" aria-hidden="true" />
          <span class="max-w-[14rem] truncate">{activeShare.folderPath}</span>
        </button>
        <span class="ml-1 min-w-0 truncate text-xs text-[var(--text-tertiary)] lg:hidden">{activeShare.folderPath}</span>
      {/if}
      <div class="flex-1"></div>
      {#if activeNote && activeShare}
        <CollabPresenceBar peers={collabPeers} status={collabStatus} />
        <IconButton
          bare
          class={navButtonClass}
          label={copiedNoteLink ? labels.linkCopied : labels.copyLink}
          data-testid="shared-copy-link"
          on:click={copyActiveNoteLink}
        >
          {#if copiedNoteLink}
            <Check class="h-5 w-5 text-[var(--green-text)]" strokeWidth="1.7" aria-hidden="true" />
          {:else}
            <Link2 class="h-5 w-5" strokeWidth="1.7" aria-hidden="true" />
          {/if}
        </IconButton>
        <IconButton
          bare
          class="relative {navButtonClass} {commentsOpen ? 'text-[var(--text-primary)]' : ''}"
          label={labels.comments}
          data-testid="shared-comments-toggle"
          aria-expanded={commentsOpen}
          on:click={() => { commentsQuote = richEditor?.getSelectedText?.() || ''; commentsOpen = !commentsOpen; }}
        >
          <MessageSquare class="h-5 w-5" strokeWidth="1.7" aria-hidden="true" />
          {#if commentsCount > 0}
            <span class="absolute right-1 top-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--monos-cta)] text-[length:var(--text-whisper)] font-semibold text-white">{commentsCount > 9 ? '9+' : commentsCount}</span>
          {/if}
        </IconButton>
      {/if}
      {#if $cloudSession.user}
        <CloudSessionBar
          user={$cloudSession.user}
          verified={$cloudSession.status === 'verified'}
          on:openSettings={() => dispatch('openSettings')}
        />
      {/if}
    </header>
    {#if activeNote && activeShare}
      <div class="flex min-h-0 flex-1 overflow-hidden">
        {#if sharedListOpen}
          <aside class="flex h-full w-56 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_35%,transparent)] max-lg:hidden" data-testid="shared-notes-sidebar">
            <div class="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {#each sharedNotes as n (n.id)}
                <button
                  type="button"
                  class="flex w-full items-center rounded-ui px-2 py-2 text-left text-xs transition {n.id === activeNote.id ? 'bg-[var(--bg-secondary)] font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]'}"
                  on:click={() => openSharedNote(n)}
                >
                  <span class="truncate">{n.name}</span>
                </button>
              {/each}
            </div>
            {#if activeShare.permission === 'write'}
              <form class="shrink-0 space-y-2 border-t border-[var(--border-subtle)] p-2" on:submit|preventDefault={createNoteInSharedFolder}>
                <FieldControl variant="boxed" size="sm" type="text" bind:value={newNoteTitle} placeholder={labels.newNotePlaceholder} class="w-full" />
                <Button variant="secondary" size="sm" type="submit" disabled={creatingNote || !newNoteTitle.trim()} class="w-full font-medium normal-case tracking-normal">
                  <Plus size="14" strokeWidth="1.7" aria-hidden="true" />
                  <span>{labels.newNoteBtn}</span>
                </Button>
              </form>
            {/if}
          </aside>
        {/if}

        <div class="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div class="shrink-0 border-b border-[var(--border-subtle)] px-4 py-3 lg:px-8">
            <div class="mx-auto max-w-[48rem] space-y-1">
              {#if activeShare.permission === 'write'}
                <input
                  type="text"
                  data-testid="shared-note-title"
                  bind:value={sharedTitle}
                  on:blur={commitSharedTitle}
                  on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
                  class="h-10 w-full bg-transparent font-serif text-2xl font-semibold text-[var(--text-primary)] outline-none focus:underline"
                />
              {:else}
                <h2 class="font-serif text-2xl font-semibold text-[var(--text-primary)]" data-testid="shared-note-title">{sharedTitle}</h2>
              {/if}
              <p class="text-xs text-[var(--text-tertiary)]">
                {activeShare.ownerEmail} / {activeShare.folderPath}{#if savingNote}, {labels.saving}{:else if status}, {status}{/if}
              </p>
            </div>
          </div>
          {#if error}
            <div role="alert" class="mx-4 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
              <span>{error}</span>
              {#if activeShare.permission === 'write'}
                <Button variant="text" size="sm" disabled={savingNote} class="shrink-0 font-medium normal-case tracking-normal" on:click={saveSharedNoteFallback}>{labels.save}</Button>
              {/if}
            </div>
          {/if}
          <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
            <RichEditor
              bind:this={richEditor}
              content={editContent}
              editable={activeShare.permission === 'write'}
              collab={collabSession}
              notePath={activeNote.path}
              linksResolve={true}
              attachmentsEnabled={activeShare.permission === 'write'}
              localFilesEnabled={false}
              resolveImageSrc={resolveSharedImageSrc}
              onImageFile={handleSharedImageFile}
              on:openNote={handleSharedWikiLink}
              onUpdate={(md) => {
                editContent = replaceFrontmatterBody(editContent, md);
                if (activeShare?.permission === 'write') collabSession?.sendCheckpoint(md);
              }}
            />
          </div>
        </div>
        {#if commentsOpen}
          <CommentsPanel
            noteId={activeNote.id}
            shareId={activeShare.id}
            canWrite={activeShare.permission === 'write'}
            selectedQuote={commentsQuote}
            refreshTick={commentsRefreshTick}
            on:count={(e) => { commentsCount = e.detail; }}
            on:jumpQuote={(e) => { richEditor?.findText?.(e.detail); }}
            onClose={() => { commentsOpen = false; }}
          />
        {/if}
      </div>
    {:else if error}
      <div class="flex flex-1 items-start justify-center p-4 lg:p-8">
        <p role="alert" class="w-full max-w-lg rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">{error}</p>
      </div>
    {:else}
      <div class="flex flex-1 items-center justify-center py-8"><Spinner size="md" /></div>
    {/if}
  {:else}
    <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
      <div class="flex items-center justify-between gap-3">
        <h1 class="flex items-center gap-2 font-serif text-3xl font-semibold text-[var(--text-primary)]">
          <Users size="24" strokeWidth="1.7" aria-hidden="true" />
          <span>{labels.title}</span>
        </h1>
        {#if activeShare}
          <Button variant="text" size="sm" on:click={() => { teardownCollab(); navigate('/shared'); }}>
            <ArrowLeft size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.back}
          </Button>
        {/if}
      </div>

      {#if error}
        <div role="alert" class="space-y-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
          <p>{error}</p>
          {#if inviteCandidateEmail}
            <Button variant="secondary" size="sm" disabled={inviting} data-testid="shared-invite-fallback" on:click={sendInviteFallback}>
              <UserPlus size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.inviteFallback(inviteCandidateEmail)}
            </Button>
          {/if}
        </div>
      {/if}

      {#if status}
        <p role="status" class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-3 py-2 text-xs text-[var(--text-primary)]">{status}</p>
      {/if}

      {#if loading}
        <div class="flex flex-1 items-center justify-center py-8"><Spinner size="md" /></div>
      {:else if activeShare}
        <div class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <Folder size="16" strokeWidth="1.7" aria-hidden="true" /> {activeShare.folderPath}
              <span class="text-xs font-normal text-[var(--text-tertiary)]">({activeShare.ownerEmail}, {activeShare.permission})</span>
            </h2>
            {#if activeShare.permission === 'write'}
              <form class="flex items-center gap-2" on:submit|preventDefault={createNoteInSharedFolder}>
                <FieldControl type="text" bind:value={newNoteTitle} placeholder={labels.newNotePlaceholder} class="h-8 text-xs" />
                <Button variant="primary" size="sm" type="submit" disabled={creatingNote || !newNoteTitle.trim()}>
                  <Plus size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.newNoteBtn}
                </Button>
              </form>
            {/if}
          </div>
          {#if sharedNotes.length === 0}
            <p class="py-8 text-center text-sm text-[var(--text-tertiary)]">{labels.emptyNotes}</p>
          {:else}
            {#each sharedNotes as n (n.id)}
              <button
                type="button"
                class="flex w-full items-center justify-between rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_40%,transparent)] px-4 py-3 text-left transition hover:bg-[var(--bg-secondary)]"
                on:click={() => openSharedNote(n)}
              >
                <div>
                  <p class="font-serif text-base font-semibold text-[var(--text-primary)]">{n.name}</p>
                  {#if n.excerpt}<p class="mt-0.5 line-clamp-1 text-xs text-[var(--text-tertiary)]">{n.excerpt}</p>{/if}
                </div>
              </button>
            {/each}
          {/if}
        </div>
      {:else}
        <div class="grid max-w-md grid-cols-2 gap-1 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'collab'}
            class="inline-flex h-8 items-center justify-center gap-1.5 rounded-ui px-3 text-xs font-medium normal-case tracking-normal transition {tab === 'collab' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
            on:click={() => { tab = 'collab'; }}
          >
            <Users size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{labels.tabCollab}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'publish'}
            data-testid="tab-publish-sections"
            class="inline-flex h-8 items-center justify-center gap-1.5 rounded-ui px-3 text-xs font-medium normal-case tracking-normal transition {tab === 'publish' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
            on:click={() => { tab = 'publish'; }}
          >
            <Globe size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{labels.tabPublish}</span>
          </button>
        </div>

        {#if tab === 'collab'}
          <form class="grid grid-cols-1 gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_40%,transparent)] p-4 sm:grid-cols-[1fr_1.4fr_auto_auto]" on:submit|preventDefault={createShare}>
            <select class="h-9 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs text-[var(--text-primary)]" bind:value={shareFolder} aria-label={labels.folder}>
              {#each folders as f (f)}<option value={f}>{f}</option>{/each}
            </select>
            <FieldControl variant="boxed" size="md" type="email" bind:value={shareEmail} placeholder={labels.email} aria-label={labels.email} class="w-full" />
            <select class="h-9 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs text-[var(--text-primary)]" bind:value={sharePermission} aria-label={labels.permission}>
              <option value="read">{labels.readOnly}</option>
              <option value="write">{labels.readWrite}</option>
            </select>
            <Button variant="primary" size="md" type="submit" disabled={busy || !shareFolder || !shareEmail} class="font-medium normal-case tracking-normal">{labels.shareBtn}</Button>
          </form>

          <section class="space-y-2">
            <h2 class="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{labels.incoming}</h2>
            {#if incoming.length === 0}
              <p class="text-xs text-[var(--text-tertiary)]">{labels.empty}</p>
            {:else}
              {#each incoming as s (s.id)}
                <div class="flex items-center justify-between rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3">
                  <button type="button" class="flex min-w-0 flex-1 items-center gap-2 text-left" on:click={() => openSharedFolder(s)}>
                    <Folder size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                    <span class="truncate text-sm font-medium text-[var(--text-primary)]">{s.folderPath}</span>
                    <span class="text-xs text-[var(--text-tertiary)]">({s.ownerEmail}, {s.permission})</span>
                  </button>
                  <Button variant="text" size="sm" on:click={() => removeShare(s.id)}>{labels.leave}</Button>
                </div>
              {/each}
            {/if}
          </section>

          <section class="space-y-2">
            <h2 class="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{labels.outgoing}</h2>
            {#if outgoing.length === 0}
              <p class="text-xs text-[var(--text-tertiary)]">{labels.empty}</p>
            {:else}
              {#each outgoing as s (s.id)}
                <div class="flex items-center justify-between rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3">
                  <button type="button" class="flex min-w-0 flex-1 items-center gap-2 text-left" on:click={() => openSharedFolder(s)}>
                    <Folder size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                    <span class="truncate text-sm font-medium text-[var(--text-primary)]">{s.folderPath}</span>
                    <span class="text-xs text-[var(--text-tertiary)]">({s.targetEmail}, {s.permission})</span>
                  </button>
                  <Button variant="text" size="sm" on:click={() => removeShare(s.id)}>
                    <Trash2 size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.revoke}
                  </Button>
                </div>
              {/each}
            {/if}
          </section>
        {:else}
          <form class="space-y-3 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_40%,transparent)] p-4" on:submit|preventDefault={publishSection} data-testid="publish-section-form">
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <select class="h-9 rounded-ui border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 text-xs text-[var(--text-primary)]" bind:value={pubFolder} aria-label={labels.folder}>
                {#each folders as f (f)}<option value={f}>{f}</option>{/each}
              </select>
              <FieldControl variant="boxed" size="md" type="text" bind:value={pubTitle} placeholder={labels.publishTitle} class="w-full" />
              <FieldControl variant="boxed" size="md" type="password" bind:value={pubPassword} placeholder={labels.publishPassword} class="w-full" />
              <FieldControl variant="boxed" size="md" type="number" min="1" max="3650" bind:value={pubDays} placeholder={labels.publishDays} class="w-full" />
            </div>
            <label class="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
              <input type="checkbox" bind:checked={pubAllowCopy} />
              <span>{labels.publishAllowCopy}</span>
            </label>
            <Button variant="primary" size="md" type="submit" disabled={busy || !pubFolder} class="font-medium normal-case tracking-normal">{labels.publishBtn}</Button>
          </form>

          <section class="space-y-2">
            {#if publicSections.length === 0}
              <p class="text-xs text-[var(--text-tertiary)]">{labels.emptyPub}</p>
            {:else}
              {#each publicSections as s (s.token)}
                <div class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3" data-testid="published-section-row">
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium text-[var(--text-primary)]">{s.title}</p>
                    <p class="truncate text-xs text-[var(--text-tertiary)]">{s.folderPath}{s.hasPassword ? ` (${labels.protected})` : ''}</p>
                  </div>
                  <div class="flex items-center gap-1.5">
                    <Button variant="secondary" size="sm" on:click={() => copyPublicUrl(s.url, s.token)}>
                      <Copy size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{copiedToken === s.token ? labels.copied : labels.copy}
                    </Button>
                    <a href={s.url} target="_blank" rel="noopener noreferrer" class="inline-flex h-8 items-center rounded-ui px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                      <ExternalLink size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.open}
                    </a>
                    <Button variant="text" size="sm" class="text-[var(--red-text)]" on:click={() => unpublishSection(s.folderPath)}>
                      <Trash2 size="14" strokeWidth="1.7" class="mr-1" aria-hidden="true" />{labels.revoke}
                    </Button>
                  </div>
                </div>
              {/each}
            {/if}
          </section>
        {/if}
      {/if}
    </div>
  {/if}
</div>
