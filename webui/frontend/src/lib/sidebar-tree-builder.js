function findNode(node, targetPath) {
  if (!node || !targetPath) return null;
  if (node.path === targetPath) return node;
  for (const child of node.children || []) {
    const found = findNode(child, targetPath);
    if (found) return found;
  }
  return null;
}

function freshChild(child) {
  const copy = {
    ...child,
    children: [],
    metadata: child.metadata && typeof child.metadata === 'object' ? { ...child.metadata } : child.metadata,
  };
  if (copy.is_dir) {
    // A direct-children page never lends its descendant state to the draft. Only a later request for that
    // folder can mark these children loaded.
    Object.assign(copy, {
      children_loaded: false,
      children_loading: false,
      children_has_more: false,
      children_total: 0,
      children_cursor: null,
      children_raw_count: 0,
    });
  }
  return copy;
}

function freshPage(page, parentPath) {
  if (!page || page.path !== parentPath || !Array.isArray(page.children)) {
    throw new Error('Invalid tree children page');
  }
  if (page.next_cursor !== undefined && page.next_cursor !== null && typeof page.next_cursor !== 'string') {
    throw new Error('Invalid tree cursor');
  }
  return { ...page, children: page.children.map(freshChild) };
}

function ancestorPaths(targetPath) {
  if (!targetPath || !targetPath.startsWith('notes/')) return [];
  const parts = targetPath.split('/');
  const folders = [];
  for (let index = 1; index < parts.length - 1; index += 1) {
    folders.push(parts.slice(0, index + 1).join('/'));
  }
  return folders;
}

/**
 * Builds a complete replacement off to the side. Previous loaded rows are requirements to find again, never
 * rows to copy: insertion can move a page boundary, and exhaustion is what distinguishes deletion from a gap.
 */
export async function buildSidebarTree({
  currentTree = null,
  expandedPaths = new Set(),
  pendingPath = null,
  loadPage,
  pageSize = 50,
  maxPages = 10000,
  isCancelled = () => false,
} = {}) {
  if (typeof loadPage !== 'function') throw new TypeError('loadPage is required');
  if (!Number.isInteger(pageSize) || pageSize < 1) throw new RangeError('pageSize must be positive');
  if (!Number.isInteger(maxPages) || maxPages < 1) throw new RangeError('maxPages must be positive');

  const states = new Map();
  const rootMetadata = { pinned: undefined, totalNotes: undefined };

  async function fetchNext(state) {
    if (state.exhausted) return false;
    if (isCancelled()) throw new Error('Tree build cancelled');
    if (state.pages >= maxPages) throw new Error('Tree page limit exceeded');
    const cursor = state.cursor;
    const offset = cursor === null ? state.rawCount : 0;
    const requestKey = cursor === null ? `offset:${offset}` : `cursor:${cursor}`;
    if (state.requestKeys.has(requestKey)) throw new Error('Tree cursor made no progress');
    state.requestKeys.add(requestKey);

    const rawPage = await loadPage(state.path, {
      cursor: cursor === null ? undefined : cursor,
      offset,
      limit: pageSize,
    });
    if (isCancelled()) throw new Error('Tree build cancelled');
    const page = freshPage(rawPage, state.path);
    if (page.children.length === 0 && page.children_has_more) throw new Error('Tree page made no progress');

    const children = state.node.children;
    const present = new Set(children.map((child) => child.path));
    for (const child of page.children) {
      state.seen.add(child.path);
      if (!present.has(child.path)) {
        present.add(child.path);
        children.push(child);
      }
    }
    const { next_cursor: nextCursor, ...pageFields } = page;
    Object.assign(state.node, pageFields, { children });
    state.rawCount += page.children.length;
    state.exhausted = !page.children_has_more;
    state.cursor = state.exhausted ? null : (nextCursor ?? null);
    state.pages += 1;
    Object.assign(state.node, {
      children_loaded: true,
      children_loading: false,
      children_raw_count: state.rawCount,
      children_cursor: state.cursor,
    });
    if (state.path === 'notes' && state.pages === 1) {
      rootMetadata.pinned = page.pinned;
      rootMetadata.totalNotes = page.total_notes;
    }
    return true;
  }

  function requirementsMet(state) {
    if (state.pages === 0) return false;
    if (state.rawCount < state.requiredRawCount) return false;
    if (!state.requiredPaths.every((path) => state.seen.has(path))) return false;
    return !state.mustExhaust || state.exhausted;
  }

  function attachToParent(state, parentState) {
    if (!parentState) return;
    const index = parentState.node.children.findIndex((child) => child.path === state.path);
    if (index >= 0) parentState.node.children[index] = state.node;
  }

  async function folderState(folderPath, parentState = null) {
    const existing = states.get(folderPath);
    if (existing) return existing;
    const previous = findNode(currentTree, folderPath);
    const wasLoaded = previous?.children_loaded === true;
    const previousChildren = wasLoaded ? (previous.children || []) : [];
    const state = {
      path: folderPath,
      node: { path: folderPath, name: folderPath.split('/').at(-1), is_dir: true, children: [] },
      cursor: null,
      rawCount: 0,
      exhausted: false,
      pages: 0,
      seen: new Set(),
      requestKeys: new Set(),
      requiredPaths: previousChildren.map((child) => child.path),
      requiredRawCount: wasLoaded
        ? (Number.isInteger(previous.children_raw_count) ? previous.children_raw_count : previousChildren.length)
        : 0,
      // A placeholder with children_loaded=false is not evidence of freshness, even if an older patch left
      // copied rows inside it. A genuinely exhausted loaded folder, however, must be read to exhaustion again.
      mustExhaust: wasLoaded && previous.children_has_more === false,
    };
    states.set(folderPath, state);
    while (!requirementsMet(state)) {
      if (!await fetchNext(state)) break;
      attachToParent(state, parentState);
    }
    attachToParent(state, parentState);
    return state;
  }

  const root = await folderState('notes');

  async function ensureChild(state, childPath) {
    for (;;) {
      const found = state.node.children.find((child) => child.path === childPath);
      if (found) return found;
      if (state.exhausted || !await fetchNext(state)) return null;
    }
  }

  async function ensurePath(targetPath) {
    if (targetPath === 'notes') return { found: true, node: root.node, parentState: null };
    if (typeof targetPath !== 'string' || !targetPath.startsWith('notes/')) return { found: false };
    const parts = targetPath.split('/');
    let state = root;
    for (let index = 1; index < parts.length; index += 1) {
      const childPath = parts.slice(0, index + 1).join('/');
      const child = await ensureChild(state, childPath);
      if (!child) return { found: false };
      if (index === parts.length - 1) return { found: true, node: child, parentState: state };
      if (!child.is_dir) return { found: false };
      state = await folderState(childPath, state);
    }
    return { found: false };
  }

  const nextExpanded = new Set();
  const requested = [...expandedPaths]
    .filter((path) => typeof path === 'string' && path.startsWith('notes/'))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  const byDepth = new Map();
  for (const folderPath of requested) {
    const depth = folderPath.split('/').length;
    if (!byDepth.has(depth)) byDepth.set(depth, []);
    byDepth.get(depth).push(folderPath);
  }
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  for (const depth of depths) {
    const group = byDepth.get(depth);
    for (let i = 0; i < group.length; i += 4) {
      const slice = group.slice(i, i + 4);
      const resolved = await Promise.all(slice.map(async (folderPath) => {
        const found = await ensurePath(folderPath);
        if (!found.found || !found.node.is_dir) return null;
        await folderState(folderPath, found.parentState);
        return folderPath;
      }));
      for (const folderPath of resolved) {
        if (folderPath) nextExpanded.add(folderPath);
      }
    }
  }

  let targetMissing = false;
  let targetPath = pendingPath || null;
  if (targetPath) {
    const found = await ensurePath(targetPath);
    targetMissing = !found.found;
    if (found.found) {
      for (const folderPath of ancestorPaths(targetPath)) nextExpanded.add(folderPath);
    } else {
      targetPath = null;
    }
  }

  if (rootMetadata.pinned !== undefined) root.node.pinned = rootMetadata.pinned;
  if (rootMetadata.totalNotes !== undefined) root.node.total_notes = rootMetadata.totalNotes;
  return {
    tree: root.node,
    expandedPaths: nextExpanded,
    targetPath,
    targetMissing,
    pinned: root.node.pinned,
    totalNotes: root.node.total_notes,
  };
}
