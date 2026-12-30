import { writable } from 'svelte/store';

// Lightweight multi-note tab list persisted in sessionStorage so open tabs
// survive refreshes inside the same window without cluttering new sessions.
const STORAGE_KEY = 'monos.openTabs';
const MAX_TABS = 12;

function readInitial() {
  try {
    const raw = globalThis.sessionStorage?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => t && (t.id || t.path)).slice(0, MAX_TABS) : [];
  } catch {
    return [];
  }
}

function persist(tabs) {
  try {
    globalThis.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify(tabs));
  } catch {
    // ignore private-browsing quota errors
  }
}

export const openTabs = writable(readInitial());

function keyOf(ref) {
  return String(ref?.id || ref?.path || ref || '');
}

function titleOf(ref) {
  if (ref?.title) return String(ref.title);
  if (ref?.name) return String(ref.name).replace(/\.md$/i, '');
  const seg = String(ref?.path || ref?.id || '').split('/').pop() || '';
  return seg.replace(/\.md$/i, '') || 'Untitled';
}

export function openTab(ref) {
  const key = keyOf(ref);
  if (!key) return;
  const hasExplicitTitle = Boolean(ref?.title || ref?.name);
  const entry = {
    id: ref?.id || key,
    path: ref?.path || '',
    title: titleOf(ref),
  };
  openTabs.update((tabs) => {
    const idx = tabs.findIndex((t) => keyOf(t) === key || (entry.path && t.path && t.path === entry.path));
    let next;
    if (idx !== -1) {
      next = [...tabs];
      next[idx] = {
        ...next[idx],
        id: entry.id || next[idx].id,
        path: entry.path || next[idx].path,
        title: hasExplicitTitle ? entry.title : (next[idx].title || entry.title),
      };
    } else {
      next = [...tabs, entry];
      if (next.length > MAX_TABS) next = next.slice(next.length - MAX_TABS);
    }
    persist(next);
    return next;
  });
}

export function closeTab(idOrPath) {
  const target = String(idOrPath || '');
  let neighbor = null;
  openTabs.update((tabs) => {
    const idx = tabs.findIndex((t) => t.id === target || t.path === target);
    if (idx === -1) return tabs;
    const next = [...tabs.slice(0, idx), ...tabs.slice(idx + 1)];
    if (next.length > 0) {
      neighbor = next[Math.min(idx, next.length - 1)];
    }
    persist(next);
    return next;
  });
  return neighbor;
}

export function updateTabTitle(idOrPath, title) {
  const target = String(idOrPath || '');
  const clean = String(title || '').trim();
  if (!target || !clean) return;
  openTabs.update((tabs) => {
    let changed = false;
    const next = tabs.map((t) => {
      if (t.id === target || t.path === target) {
        if (t.title !== clean) {
          changed = true;
          return { ...t, title: clean };
        }
      }
      return t;
    });
    if (changed) persist(next);
    return changed ? next : tabs;
  });
}

export function renameTab(oldPath, nextRef) {
  const target = String(oldPath || '');
  if (!target || !nextRef) return;
  openTabs.update((tabs) => {
    const next = tabs.map((t) => (
      t.path === target || t.id === target || (nextRef.id && t.id === nextRef.id)
        ? {
            id: nextRef.id || (t.id === t.path && nextRef.path ? nextRef.path : t.id),
            path: nextRef.path || t.path,
            title: titleOf(nextRef),
          }
        : t
    ));
    persist(next);
    return next;
  });
}

export function clearTabs() {
  openTabs.set([]);
  persist([]);
}
