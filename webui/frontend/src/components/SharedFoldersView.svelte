<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { Button, Checkbox, FieldControl, IconButton, SelectField } from '@monos/ui';
  import PageLoader from './PageLoader.svelte';
  import { ALargeSmall, ArrowLeft, Check, Copy, ExternalLink, Folder, Globe, Link2, Menu, MessageSquare, PanelLeft, Plus, Trash2, UserPlus, Users } from 'lucide-svelte';
  import { getVaultRuntime } from '../lib/vault/runtime.js';
  import { cloudSession, invite } from '../lib/cloud/session.js';
  import { getViewCache, setViewCache } from '../lib/cloud/view-cache.js';
  import { replaceFrontmatterBody, parseFrontmatter, upsertFrontmatter } from '../lib/frontmatter.js';
  import { navigate } from '../lib/router.js';
  import { locale, localizedText } from '../lib/strings.js';
  import { sidebarOpen, toggleSidebar } from '../lib/sidebar.js';
  import CollabPresenceBar from './CollabPresenceBar.svelte';
  import CloudSessionBar from './CloudSessionBar.svelte';

  let RichEditorComp = null;
  let CommentsPanelComp = null;
  let createCollabSessionFn = null;
  let sharedModulesPromise = null;

  function ensureSharedEditorModules() {
    if (RichEditorComp && CommentsPanelComp && createCollabSessionFn) return Promise.resolve();
    if (sharedModulesPromise) return sharedModulesPromise;
    sharedModulesPromise = Promise.all([
      import('./RichEditor.svelte'),
      import('./CommentsPanel.svelte'),
      import('../lib/cloud/collab.js'),
    ]).then(([richMod, commentsMod, collabMod]) => {
      RichEditorComp = richMod.default;
      CommentsPanelComp = commentsMod.default;
      createCollabSessionFn = collabMod.createCollabSession;
    }).catch((err) => {
      sharedModulesPromise = null;
      throw err;
    });
    return sharedModulesPromise;
  }

  export let routePath = '/shared';
  export let showCloudAccount = true;

  const dispatch = createEventDispatcher();

  const cachedShared = getViewCache('shared:lists');
  let loading = !cachedShared;
  let error = '';
  let status = '';
  let tab = 'collab';
  let outgoing = Array.isArray(cachedShared?.outgoing) ? cachedShared.outgoing : [];
  let incoming = Array.isArray(cachedShared?.incoming) ? cachedShared.incoming : [];
  let outgoingNotes = Array.isArray(cachedShared?.outgoingNotes) ? cachedShared.outgoingNotes : [];
  let incomingNotes = Array.isArray(cachedShared?.incomingNotes) ? cachedShared.incomingNotes : [];
  let publicSections = Array.isArray(cachedShared?.publicSections) ? cachedShared.publicSections : [];
  let folders = Array.isArray(cachedShared?.folders) ? cachedShared.folders : [];
  let listLoadSeq = 0;
  let quoteLoadSeq = 0;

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
  let pubLang = 'ru';
  let pubCustomDomain = '';
  let copiedToken = '';
  let copiedNoteLink = false;

  let activeShare = null;
  let activeNoteShare = null;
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
  let collabReady = false;
  let pendingSeedBody = null;
  let commentsOpen = false;
  let commentsCount = 0;
  let commentsRefreshTick = 0;
  let commentsQuote = '';
  let commentQuotes = [];
  let sharedToolbarOpen = false;
  let highlightCommentId = '';
  let lastSyncedRoute = '';
  let routeSyncSeq = 0;

  $: isOwner = $cloudSession.user?.role === 'owner';
  $: isRu = $locale === 'ru';
  $: activeContext = activeNoteShare || activeShare;
  $: activeIsNoteShare = Boolean(activeNoteShare);
  $: activePermission = activeContext?.permission || 'read';
  $: canEditActive = activePermission === 'write';
  $: canCommentActive = activePermission === 'write' || activePermission === 'comment';
  $: routeHasNote = (() => {
    const r = parseSharedRoute(routePath);
    return r.kind === 'note' ? Boolean(r.noteShareId) : Boolean(r.noteId);
  })();
  $: sidebarToggleLabel = $sidebarOpen ? $localizedText.header.closeSidebar : $localizedText.header.openSidebar;
  const navButtonClass = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] lg:h-8 lg:w-8';
  const topIconClass = 'h-5 w-5 lg:h-4 lg:w-4';
  $: labels = isRu
    ? {
        title: 'Общие папки и разделы',
        tabCollab: 'Совместный доступ',
        tabPublish: 'Публичные разделы',
        folder: 'Папка',
        email: 'Эл. почта',
        permission: 'Доступ',
        readOnly: 'Только чтение',
        commentOnly: 'Комментарии',
        readWrite: 'Чтение и запись',
        shareBtn: 'Поделиться',
        inviteFallback: (e) => `Пригласить ${e}`,
        invited: (e) => `Приглашение отправлено на ${e}`,
        outgoing: 'Я поделился',
        incoming: 'Доступные мне',
        sharedNotesTitle: 'Отдельные заметки',
        empty: 'Пока нет общих папок',
        emptyHint: 'Откройте доступ к разделу выше, чтобы редактировать и комментировать заметки вместе',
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
        publishLang: 'Язык сайта',
        publishDomain: 'Свой домен (docs.example.com)',
        publishAllowCopy: 'Разрешить копировать раздел в свой Monos',
        publishBtn: 'Опубликовать раздел',
        copy: 'Копировать',
        copied: 'Скопировано',
        open: 'Открыть',
        protected: 'Под паролем',
        errCollab: 'Ошибка совместного сохранения',
        errLoad: 'Не удалось загрузить общие разделы',
        errOpen: 'Не удалось открыть общий элемент',
        errShare: 'Не удалось открыть доступ к папке',
        errInvite: 'Не удалось отправить приглашение',
        errRemoveShare: 'Не удалось отозвать доступ',
        errUpdateRole: 'Не удалось обновить права',
        errPublish: 'Не удалось опубликовать раздел',
        errUnpublish: 'Не удалось снять публикацию',
        errCreateNote: 'Не удалось создать заметку',
        errSave: 'Не удалось сохранить заметку',
      }
    : {
        title: 'Shared and Published',
        tabCollab: 'Collaborators',
        tabPublish: 'Published sections',
        folder: 'Folder',
        email: 'User email',
        permission: 'Access',
        readOnly: 'Read only',
        commentOnly: 'Can comment',
        readWrite: 'Read and write',
        shareBtn: 'Share folder',
        inviteFallback: (e) => `Invite ${e}`,
        invited: (e) => `Invitation sent to ${e}`,
        outgoing: 'Shared by me',
        incoming: 'Shared with me',
        sharedNotesTitle: 'Individual notes',
        empty: 'No shared folders yet',
        emptyHint: 'Share a section above to edit and comment on notes together',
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
        publishLang: 'Site language',
        publishDomain: 'Custom domain (docs.example.com)',
        publishAllowCopy: 'Allow visitors to copy into their Monos',
        publishBtn: 'Publish section',
        copy: 'Copy',
        copied: 'Copied',
        open: 'Open',
        protected: 'Password protected',
        errCollab: 'Collaboration save error',
        errLoad: 'Failed to load shared folders',
        errOpen: 'Failed to open shared item',
        errShare: 'Failed to share folder',
        errInvite: 'Failed to send invitation',
        errRemoveShare: 'Failed to remove share',
        errUpdateRole: 'Failed to update access',
        errPublish: 'Failed to publish section',
        errUnpublish: 'Failed to revoke section',
        errCreateNote: 'Failed to create note',
        errSave: 'Failed to save',
      };

  function parseSharedRoute(rawPath) {
    const clean = String(rawPath || '/shared').split(/[?#]/)[0].replace(/\/+$/, '');
    const parts = clean.split('/').filter(Boolean);
    if (parts[0] !== 'shared') return { kind: 'none', shareId: '', noteShareId: '', noteId: '' };
    const safeDecode = (s) => {
      try { return decodeURIComponent(s || ''); } catch { return s || ''; }
    };
    if (parts[1] === 'note' && parts[2]) {
      return { kind: 'note', shareId: '', noteShareId: safeDecode(parts[2]), noteId: '' };
    }
    return {
      kind: parts[1] ? 'folder' : 'none',
      shareId: safeDecode(parts[1]),
      noteShareId: '',
      noteId: safeDecode(parts[2]),
    };
  }

  function permissionLabel(p) {
    if (p === 'write') return labels.readWrite;
    if (p === 'comment') return labels.commentOnly;
    return labels.readOnly;
  }

  function teardownCollab() {
    if (collabSession) {
      try {
        if (canEditActive && richEditor) {
          collabSession.flushCheckpoint(richEditor.getMarkdown?.());
        }
      } catch { /* ignore */ }
      collabSession.destroy();
      collabSession = null;
    }
    collabPeers = [];
    collabStatus = '';
    collabReady = false;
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

  function startCollabForNote({ share = null, noteShare = null, note }) {
    teardownCollab();
    if ((!share?.id && !noteShare?.id) || !note?.id) return;
    if (!createCollabSessionFn) return;
    collabSession = createCollabSessionFn({
      shareId: share?.id || '',
      noteShareId: noteShare?.id || '',
      noteId: note.id,
      user: $cloudSession.user,
      onSeed: (initialBody) => {
        pendingSeedBody = initialBody;
      },
      onPeersChange: (peers) => { collabPeers = peers; },
      onStatusChange: (next) => {
        collabStatus = next;
        if (next === 'connected') collabReady = true;
      },
      onTitleChange: (msg) => { applyRemoteTitle(msg?.title, msg?.version); },
      onSaved: (msg) => {
        if (activeNote && msg?.version) {
          activeNote = { ...activeNote, version: msg.version };
        }
        status = labels.saved;
      },
      onCommentsChanged: () => { commentsRefreshTick += 1; },
      onError: (msg) => { error = msg?.detail || labels.errCollab; },
    });
  }

  $: if (richEditor && pendingSeedBody !== null && collabSession && collabReady) {
    const body = pendingSeedBody;
    const session = collabSession;
    pendingSeedBody = null;
    void tick().then(() => {
      if (collabSession === session) {
        richEditor?.seedMarkdown?.(body, () => session.markSeeded(), session.roomKey);
      }
    });
  }

  function resolveSharedImageSrc(src) {
    if ((!activeShare?.id && !activeNoteShare?.id) || !src) return src;
    if (/^(?:https?:|data:|blob:)/i.test(src)) return src;
    const clean = String(src).replace(/^\.?\//, '');
    const noteDir = activeNote?.path && activeNote.path.includes('/')
      ? activeNote.path.slice(0, activeNote.path.lastIndexOf('/'))
      : (activeShare?.folderPath || '');
    const relPath = clean.startsWith('_attachments/')
      ? (noteDir ? `${noteDir}/${clean}` : clean)
      : clean;
    if (activeNoteShare?.id) {
      return `/api/cloud/shared-notes/${encodeURIComponent(activeNoteShare.id)}/attachments/raw?path=${encodeURIComponent(relPath)}`;
    }
    return `/api/cloud/shared/${encodeURIComponent(activeShare.id)}/attachments/raw?path=${encodeURIComponent(relPath)}`;
  }

  async function handleSharedImageFile(file) {
    if ((!activeShare?.id && !activeNoteShare?.id) || !activeNote?.id || !canEditActive) return null;
    const runtime = getVaultRuntime();
    const fd = new FormData();
    fd.append('name', file.name);
    fd.append('file', file, file.name);
    const url = activeNoteShare?.id
      ? `/api/cloud/shared-notes/${encodeURIComponent(activeNoteShare.id)}/attachments`
      : `/api/cloud/shared/${encodeURIComponent(activeShare.id)}/attachments?noteId=${encodeURIComponent(activeNote.id)}`;
    const res = await runtime.adapter.cloudFetchRaw(url, { method: 'POST', body: fd });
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

  let readyDispatched = false;
  function emitReady() {
    if (readyDispatched) return;
    readyDispatched = true;
    dispatch('ready');
  }

  async function loadAll({ silent = false } = {}) {
    const seq = ++listLoadSeq;
    if (!silent && !cachedShared && outgoing.length === 0 && incoming.length === 0 && publicSections.length === 0 && folders.length === 0) loading = true;
    error = '';
    try {
      const runtime = getVaultRuntime();
      if (runtime.mode !== 'cloud') return;
      const [shares, noteShares, pub, dirs] = await Promise.all([
        runtime.adapter.cloudGet('/api/cloud/shares/folders'),
        runtime.adapter.cloudGet('/api/cloud/shares/notes').catch(() => ({ outgoing: [], incoming: [] })),
        runtime.adapter.cloudGet('/api/cloud/shares/public-folders'),
        runtime.adapter.cloudGet('/api/cloud/directories'),
      ]);
      if (seq !== listLoadSeq) return;
      outgoing = shares?.outgoing || [];
      incoming = shares?.incoming || [];
      outgoingNotes = noteShares?.outgoing || [];
      incomingNotes = noteShares?.incoming || [];
      publicSections = pub?.shares || [];
      folders = (Array.isArray(dirs) ? dirs : []).map((d) => String(d).replace(/^notes\/?/, '')).filter(Boolean);
      setViewCache('shared:lists', { outgoing, incoming, outgoingNotes, incomingNotes, publicSections, folders });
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
      pubLang = isRu ? 'ru' : 'en';
    } catch (err) {
      if (seq === listLoadSeq) error = err?.body?.detail || err?.message || labels.errLoad;
    } finally {
      if (seq === listLoadSeq) {
        loading = false;
        if (parseSharedRoute(routePath).kind === 'none') emitReady();
      }
    }
  }

  function consumeCommentsQueryFlag() {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get('comments') !== '1') return false;
    params.delete('comments');
    const nextQs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash}`);
    return true;
  }

  async function preloadQuotes({ shareId = '', noteShareId = '', noteId = '' }) {
    const seq = ++quoteLoadSeq;
    const expectedNoteId = activeNote?.id || noteId;
    try {
      const runtime = getVaultRuntime();
      const url = noteShareId
        ? `/api/cloud/shared-notes/${encodeURIComponent(noteShareId)}/comments`
        : `/api/cloud/shared/${encodeURIComponent(shareId)}/notes/${encodeURIComponent(noteId)}/comments`;
      const data = await runtime.adapter.cloudGet(url);
      if (seq !== quoteLoadSeq || (expectedNoteId && activeNote?.id !== expectedNoteId)) return;
      const list = Array.isArray(data?.comments) ? data.comments : [];
      commentQuotes = list.filter((c) => !c.parentId && !c.resolvedAt && c.quote).map((c) => ({ id: c.id, quote: c.quote }));
    } catch {
      if (seq === quoteLoadSeq && (!expectedNoteId || activeNote?.id === expectedNoteId)) commentQuotes = [];
    }
  }

  async function syncFromRoute(rawPath) {
    const seq = ++routeSyncSeq;
    const parsed = parseSharedRoute(rawPath);
    if (parsed.kind === 'none') {
      teardownCollab();
      activeShare = null;
      activeNoteShare = null;
      sharedNotes = [];
      activeNote = null;
      sharedTitle = '';
      commentQuotes = [];
      highlightCommentId = '';
      commentsOpen = false;
      return;
    }
    error = '';
    try {
      const runtime = getVaultRuntime();
      if (parsed.kind === 'note') {
        activeShare = null;
        sharedNotes = [];
        if (activeNoteShare?.id === parsed.noteShareId && activeNote && collabSession) return;
        status = '';
        const [noteData] = await Promise.all([
          runtime.adapter.cloudGet(`/api/cloud/shared-notes/${encodeURIComponent(parsed.noteShareId)}`),
          ensureSharedEditorModules(),
        ]);
        if (seq !== routeSyncSeq) return;
        activeNoteShare = noteData.share;
        activeNote = noteData.note;
        sharedTitle = noteData.note.name || stemOf(noteData.note.path);
        editContent = noteData.note.content || '';
        commentsCount = Number(noteData.note?.openCommentsCount || 0);
        if (consumeCommentsQueryFlag()) commentsOpen = true;
        if (commentsCount > 0) void preloadQuotes({ noteShareId: activeNoteShare.id });
        else commentQuotes = [];
        startCollabForNote({ noteShare: activeNoteShare, note: activeNote });
        return;
      }

      activeNoteShare = null;
      const { shareId, noteId } = parsed;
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
        commentQuotes = [];
        highlightCommentId = '';
        commentsOpen = false;
        void ensureSharedEditorModules().catch(() => {});
        return;
      }
      if (activeNote?.id === noteId && collabSession) return;
      status = '';
      const [noteData] = await Promise.all([
        runtime.adapter.cloudGet(`/api/cloud/shared/${encodeURIComponent(shareId)}/notes/${encodeURIComponent(noteId)}`),
        ensureSharedEditorModules(),
      ]);
      if (seq !== routeSyncSeq) return;
      activeNote = noteData.note;
      sharedTitle = noteData.note.name || stemOf(noteData.note.path);
      editContent = noteData.note.content || '';
      commentsCount = Number(noteData.note?.openCommentsCount || 0);
      if (consumeCommentsQueryFlag()) commentsOpen = true;
      if (commentsCount > 0) void preloadQuotes({ shareId: activeShare.id, noteId: activeNote.id });
      else commentQuotes = [];
      startCollabForNote({ share: activeShare, note: activeNote });
    } catch (err) {
      if (seq === routeSyncSeq) {
        error = err?.body?.detail || err?.message || labels.errOpen;
      }
    } finally {
      if (seq === routeSyncSeq) emitReady();
    }
  }

  $: if (routePath !== lastSyncedRoute && (!loading || parseSharedRoute(routePath).kind !== 'none')) {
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
      await loadAll({ silent: true });
      dispatch('sharesChanged');
    } catch (err) {
      if (isOwner && (err?.status === 404 || err?.body?.code === 'user_not_found')) {
        inviteCandidateEmail = email;
      }
      error = err?.body?.detail || err?.message || labels.errShare;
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
      await invite({ email: inviteCandidateEmail });
      status = labels.invited(inviteCandidateEmail);
      inviteCandidateEmail = '';
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errInvite;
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
      await loadAll({ silent: true });
      dispatch('sharesChanged');
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errRemoveShare;
    }
  }

  async function updateFolderRole(id, permission) {
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPatch(`/api/cloud/shares/folders/${encodeURIComponent(id)}`, { permission });
      await loadAll({ silent: true });
      dispatch('sharesChanged');
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errUpdateRole;
    }
  }

  async function removeNoteShare(id) {
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/shares/notes/${encodeURIComponent(id)}`);
      if (activeNoteShare?.id === id) {
        teardownCollab();
        navigate('/shared');
      }
      await loadAll({ silent: true });
      dispatch('sharesChanged');
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errRemoveShare;
    }
  }

  async function updateNoteShareRole(noteId, shareId, permission) {
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudPatch(`/api/cloud/notes/${encodeURIComponent(noteId)}/collaborators/${encodeURIComponent(shareId)}`, { permission });
      await loadAll({ silent: true });
      dispatch('sharesChanged');
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errUpdateRole;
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
        lang: pubLang,
        customDomain: pubCustomDomain.trim() || null,
      });
      pubTitle = '';
      pubPassword = '';
      pubDays = '';
      pubCustomDomain = '';
      await loadAll({ silent: true });
      dispatch('sharesChanged');
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errPublish;
    } finally {
      busy = false;
    }
  }

  async function unpublishSection(folderPath) {
    try {
      const runtime = getVaultRuntime();
      await runtime.adapter.cloudDel(`/api/cloud/shares/public-folders?path=${encodeURIComponent(folderPath)}`);
      await loadAll({ silent: true });
      dispatch('sharesChanged');
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errUnpublish;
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
    if (!activeNote) return;
    try {
      const url = activeNoteShare?.id
        ? `${window.location.origin}/shared/note/${encodeURIComponent(activeNoteShare.id)}`
        : `${window.location.origin}/shared/${encodeURIComponent(activeShare.id)}/${encodeURIComponent(activeNote.id)}`;
      await navigator.clipboard.writeText(url);
      copiedNoteLink = true;
      setTimeout(() => { copiedNoteLink = false; }, 1800);
    } catch { /* ignore */ }
  }

  function openSharedFolder(share) {
    navigate(`/shared/${encodeURIComponent(share.id)}`);
  }

  function openDirectSharedNote(share) {
    navigate(`/shared/note/${encodeURIComponent(share.id)}`);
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
      error = err?.body?.detail || err?.message || labels.errCreateNote;
    } finally {
      creatingNote = false;
    }
  }

  async function commitSharedTitle() {
    if (!activeNote || !canEditActive) return;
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
    if (!activeNote || savingNote || !canEditActive) return;
    savingNote = true;
    error = '';
    status = '';
    try {
      if (collabSession) {
        const md = richEditor?.getMarkdown?.() ?? editContent;
        collabSession.flushCheckpoint(md);
      } else {
        const runtime = getVaultRuntime();
        const url = activeNoteShare?.id
          ? `/api/cloud/shared-notes/${encodeURIComponent(activeNoteShare.id)}`
          : `/api/cloud/shared/${encodeURIComponent(activeShare.id)}/notes/${encodeURIComponent(activeNote.id)}`;
        const res = await runtime.adapter.cloudPut(url, { content: editContent, baseVersion: activeNote.version });
        activeNote = res.note;
      }
      status = labels.saved;
    } catch (err) {
      error = err?.body?.detail || err?.message || labels.errSave;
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
    if (!activeNote || !canEditActive) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && String(event.key || '').toLowerCase() === 's') {
      event.preventDefault();
      void saveSharedNoteFallback();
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
    void loadAll();
    const onCloudCommentsChanged = (event) => {
      const targetNoteId = activeNote?.id || '';
      if (!targetNoteId || event?.detail?.noteId !== targetNoteId) return;
      commentsRefreshTick += 1;
      if (!commentsOpen && (activeShare?.id || activeNoteShare?.id)) {
        const runtime = getVaultRuntime();
        const url = activeNoteShare?.id
          ? `/api/cloud/shared-notes/${encodeURIComponent(activeNoteShare.id)}/comments`
          : `/api/cloud/shared/${encodeURIComponent(activeShare.id)}/notes/${encodeURIComponent(targetNoteId)}/comments`;
        void runtime.adapter.cloudGet(url)
          .then((data) => {
            if (activeNote?.id !== targetNoteId) return;
            const list = Array.isArray(data?.comments) ? data.comments : [];
            const openList = list.filter((c) => !c.parentId && !c.resolvedAt);
            commentsCount = openList.length;
            commentQuotes = openList.filter((c) => c.quote).map((c) => ({ id: c.id, quote: c.quote }));
          })
          .catch(() => {});
      }
    };
    window.addEventListener('monos:cloud-comments-changed', onCloudCommentsChanged);
    return () => {
      mq?.removeEventListener?.('change', syncPhone);
      window.removeEventListener('monos:cloud-comments-changed', onCloudCommentsChanged);
    };
  });
  onDestroy(() => { teardownCollab(); });
</script>

<svelte:window on:keydown={handleKeydown} />

<div class="flex h-full w-full flex-col overflow-hidden" data-testid="shared-folders-view">
  {#if (activeNote && activeContext) || routeHasNote}
    <header
      class="window-drag-bar window-top-row window-content-bar relative flex min-h-14 shrink-0 items-center gap-1 border-b border-[var(--monos-hairline)] bg-[var(--bg-primary)] sm:gap-2"
      data-sidebar-open={$sidebarOpen ? 'true' : 'false'}
    >
      <IconButton bare on:click={closeActiveNote} class={navButtonClass} label={labels.back}>
        <ArrowLeft class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
      </IconButton>
      <IconButton bare on:click={toggleSidebar} class={navButtonClass} label={sidebarToggleLabel}>
        <PanelLeft class="hidden h-4 w-4 lg:block" strokeWidth="1.7" aria-hidden="true" />
        <Menu class="h-5 w-5 lg:hidden" strokeWidth="1.7" aria-hidden="true" />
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
      {:else if activeNoteShare}
        <span class="ml-1 min-w-0 truncate text-xs text-[var(--text-tertiary)]">{activeNoteShare.noteTitle || sharedTitle}</span>
      {/if}
      <div class="flex-1"></div>
      {#if activeNote && activeContext}
        <CollabPresenceBar peers={collabPeers} status={collabStatus} />
        {#if !isPhone}
          {#if canEditActive}
            <IconButton
              bare
              class="{navButtonClass} {sharedToolbarOpen ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
              label={isRu ? 'Панель форматирования' : 'Formatting toolbar'}
              aria-pressed={sharedToolbarOpen}
              data-testid="shared-format-toolbar-toggle"
              on:click={() => { sharedToolbarOpen = !sharedToolbarOpen; }}
            >
              <ALargeSmall class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
            </IconButton>
          {/if}
          <IconButton
            bare
            class={navButtonClass}
            label={copiedNoteLink ? labels.linkCopied : labels.copyLink}
            data-testid="shared-copy-link"
            on:click={copyActiveNoteLink}
          >
            {#if copiedNoteLink}
              <Check class="{topIconClass} text-[var(--green-text)]" strokeWidth="1.7" aria-hidden="true" />
            {:else}
              <Link2 class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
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
            <MessageSquare class={topIconClass} strokeWidth="1.7" aria-hidden="true" />
            {#if commentsCount > 0}
              <span class="absolute right-0.5 top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-ui px-1 bg-[var(--monos-cta)] text-[length:var(--text-whisper)] font-semibold text-[var(--monos-cta-ink)]">{commentsCount > 9 ? '9+' : commentsCount}</span>
            {/if}
          </IconButton>
        {/if}
      {/if}
      {#if showCloudAccount && $cloudSession.user}
        <CloudSessionBar
          user={$cloudSession.user}
          verified={$cloudSession.status === 'verified'}
          on:openSettings={() => dispatch('openSettings')}
          on:openInbox={() => dispatch('openInbox')}
        />
      {/if}
    </header>
    {#if activeNote && activeContext}
      <div class="flex min-h-0 flex-1 overflow-hidden">
        {#if !activeIsNoteShare && sharedListOpen}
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
            {#if canEditActive}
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
          <div class="shrink-0 border-b border-[var(--border-subtle)] px-4 py-3 lg:px-12">
            <div class="mx-auto max-w-[48rem] space-y-1">
              {#if canEditActive}
                <input
                  type="text"
                  data-testid="shared-note-title"
                  bind:value={sharedTitle}
                  on:blur={commitSharedTitle}
                  on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
                  class="h-10 w-full !border-none bg-transparent font-serif text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)] outline-none"
                />
              {:else}
                <h2 class="font-serif text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)]" data-testid="shared-note-title">{sharedTitle}</h2>
              {/if}
              <p class="text-xs text-[var(--text-tertiary)]">
                {#if activeNoteShare}{activeNoteShare.ownerEmail}, {permissionLabel(activePermission)}{:else}{activeShare.ownerEmail} / {activeShare.folderPath}, {permissionLabel(activePermission)}{/if}{#if savingNote}, {labels.saving}{:else if status}, {status}{/if}
              </p>
            </div>
          </div>
          {#if error}
            <div role="alert" class="mx-4 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
              <span>{error}</span>
              {#if canEditActive}
                <Button variant="text" size="sm" disabled={savingNote} class="shrink-0 font-medium normal-case tracking-normal" on:click={saveSharedNoteFallback}>{labels.save}</Button>
              {/if}
            </div>
          {/if}
          <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
            {#if RichEditorComp}
            <svelte:component
              this={RichEditorComp}
              bind:this={richEditor}
              content={editContent}
              editable={canEditActive}
              showToolbar={canEditActive && sharedToolbarOpen}
              bubbleToolbar={canEditActive}
              commentSelectionEnabled={canCommentActive}
              collab={collabReady ? collabSession : null}
              {commentQuotes}
              notePath={activeNote.path}
              linksResolve={!activeIsNoteShare}
              attachmentsEnabled={canEditActive}
              localFilesEnabled={false}
              resolveImageSrc={resolveSharedImageSrc}
              onImageFile={handleSharedImageFile}
              on:openNote={handleSharedWikiLink}
              on:commentQuoteClick={(event) => {
                highlightCommentId = event.detail?.id || '';
                commentsOpen = true;
              }}
              on:commentSelection={(event) => {
                commentsQuote = event.detail?.quote || '';
                commentsOpen = true;
              }}
              onUpdate={(md) => {
                editContent = replaceFrontmatterBody(editContent, md);
                if (canEditActive) collabSession?.sendCheckpoint(md);
              }}
            />
            {:else}
              <PageLoader />
            {/if}
          </div>
        </div>
        {#if commentsOpen && CommentsPanelComp}
          <svelte:component
            this={CommentsPanelComp}
            noteId={activeNote.id}
            shareId={activeShare?.id || ''}
            noteShareId={activeNoteShare?.id || ''}
            canWrite={canCommentActive}
            selectedQuote={commentsQuote}
            {highlightCommentId}
            refreshTick={commentsRefreshTick}
            on:count={(e) => { commentsCount = e.detail; }}
            on:quotes={(e) => { commentQuotes = Array.isArray(e.detail) ? e.detail : []; }}
            on:jumpQuote={(e) => { richEditor?.findText?.(e.detail); }}
            onClose={() => { commentsOpen = false; highlightCommentId = ''; }}
          />
        {/if}
      </div>
      {#if isPhone}
        <footer
          class="safe-footer-bar relative flex shrink-0 items-center justify-around gap-1 border-t border-[var(--monos-hairline)] bg-[var(--bg-primary)] px-2"
          data-testid="shared-mobile-footer"
        >
          {#if canEditActive}
            <IconButton
              bare
              type="button"
              class="inline-flex h-11 min-w-11 flex-1 basis-0 flex-col items-center justify-center gap-0.5 rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {sharedToolbarOpen ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
              label={isRu ? 'Панель форматирования' : 'Formatting toolbar'}
              aria-pressed={sharedToolbarOpen}
              data-testid="shared-format-toolbar-toggle"
              on:click={() => { sharedToolbarOpen = !sharedToolbarOpen; }}
            >
              <ALargeSmall size="16" strokeWidth="1.7" aria-hidden="true" />
              <span class="max-w-full truncate text-[length:var(--text-whisper)] leading-none">{isRu ? 'Формат' : 'Format'}</span>
            </IconButton>
          {/if}
          <IconButton
            bare
            type="button"
            class="inline-flex h-11 min-w-11 flex-1 basis-0 flex-col items-center justify-center gap-0.5 rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]"
            label={copiedNoteLink ? labels.linkCopied : labels.copyLink}
            data-testid="shared-copy-link"
            on:click={copyActiveNoteLink}
          >
            {#if copiedNoteLink}
              <Check size="16" strokeWidth="1.7" class="text-[var(--green-text)]" aria-hidden="true" />
            {:else}
              <Link2 size="16" strokeWidth="1.7" aria-hidden="true" />
            {/if}
            <span class="max-w-full truncate text-[length:var(--text-whisper)] leading-none">{copiedNoteLink ? labels.linkCopied : (isRu ? 'Ссылка' : 'Link')}</span>
          </IconButton>
          <IconButton
            bare
            type="button"
            class="relative inline-flex h-11 min-w-11 flex-1 basis-0 flex-col items-center justify-center gap-0.5 rounded-ui text-[var(--text-secondary)] transition hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)] {commentsOpen ? 'bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] text-[var(--text-primary)]' : ''}"
            label={labels.comments}
            data-testid="shared-comments-toggle"
            aria-expanded={commentsOpen}
            on:click={() => { commentsQuote = richEditor?.getSelectedText?.() || ''; commentsOpen = !commentsOpen; }}
          >
            <span class="relative inline-flex">
              <MessageSquare size="16" strokeWidth="1.7" aria-hidden="true" />
              {#if commentsCount > 0}
                <span class="absolute -right-2 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-ui px-1 bg-[var(--monos-cta)] text-[length:var(--text-whisper)] font-semibold text-[var(--monos-cta-ink)]">{commentsCount > 9 ? '9+' : commentsCount}</span>
              {/if}
            </span>
            <span class="max-w-full truncate text-[length:var(--text-whisper)] leading-none">{labels.comments}</span>
          </IconButton>
        </footer>
      {/if}
    {:else if error}
      <div class="flex flex-1 items-start justify-center p-4 lg:p-8">
        <div role="alert" class="flex w-full max-w-lg flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
          <span>{error}</span>
          <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => void syncFromRoute(routePath)}>{$localizedText.cloud.retry}</Button>
        </div>
      </div>
    {:else}
      <PageLoader />
    {/if}
  {:else}
    <div class="h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8">
      <div class="mx-auto flex max-w-4xl flex-col gap-4">
      <div class="flex items-center justify-between gap-3">
        <h1 class="font-serif text-3xl font-bold tracking-tight text-[var(--text-primary)]">
          {labels.title}
        </h1>
        {#if activeShare}
          <Button variant="text" size="sm" class="font-medium normal-case tracking-normal" on:click={() => { teardownCollab(); navigate('/shared'); }}>
            <ArrowLeft size="14" strokeWidth="1.7" aria-hidden="true" />{labels.back}
          </Button>
        {/if}
      </div>

      {#if error}
        <div role="alert" class="space-y-2 rounded-ui border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-xs text-[var(--red-text)]">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p>{error}</p>
            {#if !inviteCandidateEmail}
              <Button variant="secondary" size="sm" type="button" class="normal-case tracking-normal font-medium" on:click={() => void (activeShare ? syncFromRoute(routePath) : loadAll())}>{$localizedText.cloud.retry}</Button>
            {/if}
          </div>
          {#if inviteCandidateEmail}
            <div class="flex justify-end">
              <Button variant="secondary" size="sm" disabled={inviting} data-testid="shared-invite-fallback" class="font-medium normal-case tracking-normal" on:click={sendInviteFallback}>
                <UserPlus size="14" strokeWidth="1.7" aria-hidden="true" />{labels.inviteFallback(inviteCandidateEmail)}
              </Button>
            </div>
          {/if}
        </div>
      {/if}

      {#if status}
        <p role="status" class="rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,transparent)] px-3 py-2 text-xs text-[var(--text-primary)]">{status}</p>
      {/if}

      {#if loading || (parseSharedRoute(routePath).kind === 'folder' && !activeShare && !error)}
        <PageLoader />
      {:else if error && !activeShare && outgoing.length === 0 && incoming.length === 0 && outgoingNotes.length === 0 && incomingNotes.length === 0 && publicSections.length === 0 && folders.length === 0}
        <div></div>
      {:else if activeShare}
        <div class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <Folder size="16" strokeWidth="1.7" aria-hidden="true" /> {activeShare.folderPath}
              <span class="text-xs font-normal text-[var(--text-tertiary)]">({activeShare.ownerEmail}, {permissionLabel(activeShare.permission)})</span>
            </h2>
            {#if activeShare.permission === 'write'}
              <form class="flex flex-wrap items-center justify-end gap-2" on:submit|preventDefault={createNoteInSharedFolder}>
                <div class="min-w-44 flex-1">
                  <FieldControl variant="boxed" size="sm" type="text" bind:value={newNoteTitle} placeholder={labels.newNotePlaceholder} class="w-full" />
                </div>
                <Button variant="primary" size="sm" type="submit" class="shrink-0 font-medium normal-case tracking-normal" disabled={creatingNote || !newNoteTitle.trim()}>
                  <Plus size="14" strokeWidth="1.7" aria-hidden="true" />{labels.newNoteBtn}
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
        <div class="grid max-w-md grid-cols-2 gap-1 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_55%,transparent)] p-1" role="tablist" aria-label={labels.title}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'collab'}
            class="inline-flex h-9 max-sm:min-h-11 items-center justify-center gap-1.5 rounded-ui px-3 text-xs font-medium normal-case tracking-normal transition sm:h-8 {tab === 'collab' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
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
            class="inline-flex h-9 max-sm:min-h-11 items-center justify-center gap-1.5 rounded-ui px-3 text-xs font-medium normal-case tracking-normal transition sm:h-8 {tab === 'publish' ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
            on:click={() => { tab = 'publish'; }}
          >
            <Globe size="14" strokeWidth="1.7" aria-hidden="true" />
            <span>{labels.tabPublish}</span>
          </button>
        </div>

        {#if tab === 'collab'}
          <form class="grid grid-cols-1 gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_40%,transparent)] p-4 sm:grid-cols-[1fr_1.4fr_auto_auto]" on:submit|preventDefault={createShare}>
            <FieldControl
              as="select"
              variant="boxed"
              size="md"
              bind:value={shareFolder}
              aria-label={labels.folder}
              options={folders.map((f) => ({ value: f, label: f }))}
              class="w-full"
            />
            <FieldControl variant="boxed" size="md" type="email" bind:value={shareEmail} placeholder={labels.email} aria-label={labels.email} class="w-full" />
            <FieldControl
              as="select"
              variant="boxed"
              size="md"
              bind:value={sharePermission}
              aria-label={labels.permission}
              options={[
                { value: 'read', label: labels.readOnly },
                { value: 'comment', label: labels.commentOnly },
                { value: 'write', label: labels.readWrite },
              ]}
              class="w-full sm:w-auto"
            />
            <Button variant="primary" size="md" type="submit" disabled={busy || !shareFolder || !shareEmail} class="justify-self-end font-medium normal-case tracking-normal">{labels.shareBtn}</Button>
          </form>

          {#if incoming.length === 0 && incomingNotes.length === 0 && outgoing.length === 0 && outgoingNotes.length === 0}
            <div class="flex flex-col items-center justify-center gap-2 py-8 text-center" data-testid="shared-empty">
              <span class="inline-flex h-10 w-10 items-center justify-center rounded-ui bg-[var(--bg-secondary)] text-[var(--text-tertiary)]">
                <Users size="20" strokeWidth="1.7" aria-hidden="true" />
              </span>
              <p class="text-sm font-medium text-[var(--text-secondary)]">{labels.empty}</p>
              <p class="max-w-sm text-xs leading-relaxed text-[var(--text-tertiary)]">{labels.emptyHint}</p>
            </div>
          {:else}
            {#if incoming.length > 0 || incomingNotes.length > 0}
              <section class="space-y-2">
                <h2 class="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{labels.incoming}</h2>
                {#each incoming as s (s.id)}
                  <div class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3">
                    <button type="button" class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left max-sm:min-h-11" on:click={() => openSharedFolder(s)}>
                      <Folder size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                      <span class="truncate text-sm font-medium text-[var(--text-primary)]">{s.folderPath}</span>
                      <span class="text-xs text-[var(--text-tertiary)]">({s.ownerEmail}, {permissionLabel(s.permission)})</span>
                    </button>
                    <Button variant="text" size="sm" class="ml-auto shrink-0 font-medium normal-case tracking-normal max-sm:min-h-11" on:click={() => removeShare(s.id)}>{labels.leave}</Button>
                  </div>
                {/each}
                {#each incomingNotes as ns (ns.id)}
                  <div class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3">
                    <button type="button" class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left max-sm:min-h-11" on:click={() => openDirectSharedNote(ns)}>
                      <span class="truncate text-sm font-medium text-[var(--text-primary)]">{ns.noteTitle}</span>
                      <span class="text-xs text-[var(--text-tertiary)]">({ns.ownerEmail}, {permissionLabel(ns.permission)})</span>
                    </button>
                    <Button variant="text" size="sm" class="ml-auto shrink-0 font-medium normal-case tracking-normal max-sm:min-h-11" on:click={() => removeNoteShare(ns.id)}>{labels.leave}</Button>
                  </div>
                {/each}
              </section>
            {/if}

            {#if outgoing.length > 0 || outgoingNotes.length > 0}
              <section class="space-y-2">
                <h2 class="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{labels.outgoing}</h2>
                {#each outgoing as s (s.id)}
                  <div class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3">
                    <button type="button" class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left max-sm:min-h-11" on:click={() => openSharedFolder(s)}>
                      <Folder size="16" strokeWidth="1.7" class="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                      <span class="truncate text-sm font-medium text-[var(--text-primary)]">{s.folderPath}</span>
                      <span class="text-xs text-[var(--text-tertiary)]">({s.targetEmail})</span>
                    </button>
                    <div class="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
                      <SelectField
                        variant="boxed"
                        size="sm"
                        value={s.permission}
                        aria-label={s.targetEmail}
                        options={[
                          { value: 'read', label: labels.readOnly },
                          { value: 'comment', label: labels.commentOnly },
                          { value: 'write', label: labels.readWrite },
                        ]}
                        on:change={(e) => updateFolderRole(s.id, e.currentTarget.value)}
                      />
                      <Button variant="text" size="sm" class="font-medium normal-case tracking-normal max-sm:min-h-11" on:click={() => removeShare(s.id)}>
                        <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />{labels.revoke}
                      </Button>
                    </div>
                  </div>
                {/each}
                {#each outgoingNotes as ns (ns.id)}
                  <div class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3">
                    <button type="button" class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left max-sm:min-h-11" on:click={() => openDirectSharedNote(ns)}>
                      <span class="truncate text-sm font-medium text-[var(--text-primary)]">{ns.noteTitle}</span>
                      <span class="text-xs text-[var(--text-tertiary)]">({ns.targetEmail})</span>
                    </button>
                    <div class="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
                      <SelectField
                        variant="boxed"
                        size="sm"
                        value={ns.permission}
                        aria-label={ns.targetEmail}
                        options={[
                          { value: 'read', label: labels.readOnly },
                          { value: 'comment', label: labels.commentOnly },
                          { value: 'write', label: labels.readWrite },
                        ]}
                        on:change={(e) => updateNoteShareRole(ns.noteId, ns.id, e.currentTarget.value)}
                      />
                      <Button variant="text" size="sm" class="font-medium normal-case tracking-normal max-sm:min-h-11" on:click={() => removeNoteShare(ns.id)}>
                        <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />{labels.revoke}
                      </Button>
                    </div>
                  </div>
                {/each}
              </section>
            {/if}
          {/if}
        {:else}
          <form class="space-y-3 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_40%,transparent)] p-4" on:submit|preventDefault={publishSection} data-testid="publish-section-form">
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <FieldControl
                as="select"
                variant="boxed"
                size="md"
                bind:value={pubFolder}
                aria-label={labels.folder}
                options={folders.map((f) => ({ value: f, label: f }))}
                class="w-full"
              />
              <FieldControl variant="boxed" size="md" type="text" bind:value={pubTitle} placeholder={labels.publishTitle} class="w-full" />
              <FieldControl variant="boxed" size="md" type="password" bind:value={pubPassword} placeholder={labels.publishPassword} class="w-full" />
              <FieldControl variant="boxed" size="md" type="number" min="1" max="3650" bind:value={pubDays} placeholder={labels.publishDays} class="w-full" />
              <FieldControl
                as="select"
                variant="boxed"
                size="md"
                bind:value={pubLang}
                aria-label={labels.publishLang}
                options={[
                  { value: 'ru', label: 'Русский' },
                  { value: 'en', label: 'English' },
                ]}
                class="w-full"
              />
              <FieldControl variant="boxed" size="md" type="text" bind:value={pubCustomDomain} placeholder={labels.publishDomain} class="w-full" />
            </div>
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="flex min-h-7 max-sm:min-h-11 items-center">
                <Checkbox bind:checked={pubAllowCopy}>{labels.publishAllowCopy}</Checkbox>
              </div>
              <Button variant="primary" size="md" type="submit" disabled={busy || !pubFolder} class="ml-auto font-medium normal-case tracking-normal max-sm:min-h-11">{labels.publishBtn}</Button>
            </div>
          </form>

          <section class="space-y-2">
            {#if publicSections.length === 0}
              <p class="text-xs text-[var(--text-tertiary)]">{labels.emptyPub}</p>
            {:else}
              {#each publicSections as s (s.token)}
                <div class="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--bg-secondary)_30%,transparent)] px-4 py-3" data-testid="published-section-row">
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium text-[var(--text-primary)]">{s.title}</p>
                    <p class="truncate text-xs text-[var(--text-tertiary)]">{s.folderPath}{s.customDomain ? `, ${s.customDomain}` : ''}{s.hasPassword ? ` (${labels.protected})` : ''}</p>
                  </div>
                  <div class="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                    <Button variant="text" size="sm" class="font-medium normal-case tracking-normal text-[var(--red-text)] max-sm:min-h-11" on:click={() => unpublishSection(s.folderPath)}>
                      <Trash2 size="14" strokeWidth="1.7" aria-hidden="true" />{labels.revoke}
                    </Button>
                    <Button variant="quiet" size="sm" href={s.url} target="_blank" rel="noopener noreferrer" class="font-medium normal-case tracking-normal max-sm:min-h-11">
                      <ExternalLink size="14" strokeWidth="1.7" aria-hidden="true" />{labels.open}
                    </Button>
                    <Button variant="secondary" size="sm" class="font-medium normal-case tracking-normal max-sm:min-h-11" on:click={() => copyPublicUrl(s.url, s.token)}>
                      <Copy size="14" strokeWidth="1.7" aria-hidden="true" />{copiedToken === s.token ? labels.copied : labels.copy}
                    </Button>
                  </div>
                </div>
              {/each}
            {/if}
          </section>
        {/if}
      {/if}
      </div>
    </div>
  {/if}
</div>
