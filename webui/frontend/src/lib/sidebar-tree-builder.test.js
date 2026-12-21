import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSidebarTree } from './sidebar-tree-builder.js';

function note(path, key) {
  const name = path.split('/').at(-1);
  return { path, name, key, is_dir: false, children: [], metadata: { title: name.replace(/\.md$/, ''), tags: [], pinned: false } };
}

function folder(path, key) {
  const name = path.split('/').at(-1);
  return { path, name, key, is_dir: true };
}

function pageNode(row) {
  return row.is_dir
    ? { path: row.path, name: row.name, is_dir: true, children: [], children_loaded: false, children_loading: false, children_has_more: false, children_total: 0, metadata: null }
    : { path: row.path, name: row.name, is_dir: false, children: [], metadata: { ...row.metadata } };
}

function harness(initialRows, { pageSize = 2 } = {}) {
  const rows = new Map(Object.entries(initialRows).map(([path, entries]) => [path, entries.map((row) => ({ ...row }))]));
  const calls = [];
  let failure = null;
  const loadPage = async (path, { cursor, offset = 0, limit = pageSize } = {}) => {
    calls.push({ path, cursor, offset, limit });
    if (failure) throw failure;
    const entries = [...(rows.get(path) || [])].sort((a, b) => a.key - b.key);
    const start = cursor === undefined || cursor === null
      ? offset
      : entries.findIndex((row) => row.key > Number(cursor));
    const safeStart = start < 0 ? entries.length : start;
    const raw = entries.slice(safeStart, safeStart + limit);
    const hasMore = safeStart + raw.length < entries.length;
    return {
      path,
      name: path.split('/').at(-1),
      is_dir: true,
      children: raw.map(pageNode),
      children_loaded: true,
      children_loading: false,
      children_has_more: hasMore,
      children_total: entries.length,
      limit,
      offset: safeStart,
      next_cursor: hasMore && raw.length ? String(raw.at(-1).key) : null,
      ...(path === 'notes' ? { total_notes: 99, pinned: [{ path: 'notes/Pinned.md', name: 'Pinned' }] } : {}),
    };
  };
  return {
    calls,
    loadPage,
    setRows(path, entries) { rows.set(path, entries); },
    fail(error) { failure = error; },
  };
}

function loadedNode(path, children, { hasMore = false, rawCount = children.length } = {}) {
  return {
    path,
    name: path.split('/').at(-1),
    is_dir: true,
    children,
    children_loaded: true,
    children_loading: false,
    children_has_more: hasMore,
    children_total: children.length,
    children_raw_count: rawCount,
    children_cursor: hasMore ? 'old-cursor' : null,
  };
}

test('builds nested expanded folders from fresh pages without mutating the visible tree', async () => {
  const stale = note('notes/Work/Stale.md', 1);
  const current = loadedNode('notes', [loadedNode('notes/Work', [stale])]);
  const before = structuredClone(current);
  const h = harness({
    notes: [folder('notes/Work', 1), note('notes/Inbox.md', 2)],
    'notes/Work': [note('notes/Work/Alpha.md', 1), folder('notes/Work/Nested', 2)],
    'notes/Work/Nested': [note('notes/Work/Nested/Deep.md', 1)],
  }, { pageSize: 1 });

  const result = await buildSidebarTree({
    currentTree: current,
    expandedPaths: new Set(['notes/Work', 'notes/Work/Nested']),
    loadPage: h.loadPage,
    pageSize: 1,
  });

  assert.deepEqual(current, before, 'the visible object graph is untouched');
  assert.deepEqual(result.tree.children.map((node) => node.path), ['notes/Work', 'notes/Inbox.md']);
  const work = result.tree.children[0];
  assert.deepEqual(work.children.map((node) => node.path), ['notes/Work/Alpha.md', 'notes/Work/Nested']);
  assert.deepEqual(work.children[1].children.map((node) => node.path), ['notes/Work/Nested/Deep.md']);
  assert.equal(JSON.stringify(result.tree).includes('Stale.md'), false, 'stale copied descendants never become fresh state');
  assert.deepEqual([...result.expandedPaths].sort(), ['notes/Work', 'notes/Work/Nested']);
  assert.deepEqual(result.pinned, [{ path: 'notes/Pinned.md', name: 'Pinned' }]);
  assert.equal(h.calls.some((call) => call.cursor !== undefined && call.offset !== 0), false, 'cursor pages never mix in offset');
});

test('keeps previously visible root rows when earlier rows are inserted', async () => {
  const current = loadedNode('notes', [note('notes/A.md', 2), note('notes/C.md', 4)], { hasMore: true, rawCount: 2 });
  const h = harness({
    notes: [note('notes/0.md', 1), note('notes/A.md', 2), note('notes/B.md', 3), note('notes/C.md', 4), note('notes/D.md', 5)],
  }, { pageSize: 2 });

  const result = await buildSidebarTree({ currentTree: current, loadPage: h.loadPage, pageSize: 2 });

  assert.deepEqual(result.tree.children.map((node) => node.path), ['notes/0.md', 'notes/A.md', 'notes/B.md', 'notes/C.md']);
  assert.equal(result.tree.children_has_more, true);
  assert.equal(result.tree.children_raw_count, 4);
  assert.equal(result.tree.children_cursor, '4');
  assert.equal(Object.hasOwn(result.tree, 'next_cursor'), false, 'raw next_cursor is not kept on the built node');
});

test('built tree nodes drop raw next_cursor when exhausted', async () => {
  const h = harness({ notes: [note('notes/A.md', 1)] }, { pageSize: 5 });
  const result = await buildSidebarTree({ loadPage: h.loadPage, pageSize: 5 });
  assert.equal(result.tree.children_cursor, null);
  assert.equal(Object.hasOwn(result.tree, 'next_cursor'), false, 'exhausted node carries only children_cursor');
});

test('keeps previously visible nested rows through a pagination shift', async () => {
  const work = loadedNode('notes/Work', [note('notes/Work/A.md', 2), note('notes/Work/C.md', 4)], { hasMore: true, rawCount: 2 });
  const current = loadedNode('notes', [work]);
  const h = harness({
    notes: [folder('notes/Work', 1)],
    'notes/Work': [note('notes/Work/0.md', 1), note('notes/Work/A.md', 2), note('notes/Work/B.md', 3), note('notes/Work/C.md', 4)],
  }, { pageSize: 2 });

  const result = await buildSidebarTree({
    currentTree: current,
    expandedPaths: new Set(['notes/Work']),
    loadPage: h.loadPage,
    pageSize: 2,
  });

  assert.deepEqual(result.tree.children[0].children.map((node) => node.path), [
    'notes/Work/0.md', 'notes/Work/A.md', 'notes/Work/B.md', 'notes/Work/C.md',
  ]);
});

test('pages a pending nested target into the draft before returning it', async () => {
  const current = loadedNode('notes', [], { hasMore: true, rawCount: 0 });
  const h = harness({
    notes: [folder('notes/A', 1), folder('notes/Work', 2)],
    'notes/Work': [note('notes/Work/0.md', 1), note('notes/Work/Target.md', 2)],
  }, { pageSize: 1 });

  const result = await buildSidebarTree({
    currentTree: current,
    pendingPath: 'notes/Work/Target.md',
    loadPage: h.loadPage,
    pageSize: 1,
  });

  assert.equal(result.targetMissing, false);
  assert.equal(result.targetPath, 'notes/Work/Target.md');
  assert.deepEqual([...result.expandedPaths], ['notes/Work']);
  const work = result.tree.children.find((node) => node.path === 'notes/Work');
  assert.deepEqual(work.children.map((node) => node.path), ['notes/Work/0.md', 'notes/Work/Target.md']);
  assert.equal(h.calls.filter((call) => call.path === 'notes/Work').length, 2);
});

test('removes expanded and pending paths only after exhaustion proves absence', async () => {
  const current = loadedNode('notes', [folder('notes/Work', 1)]);
  const h = harness({ notes: [note('notes/A.md', 1), note('notes/B.md', 2)] }, { pageSize: 1 });

  const result = await buildSidebarTree({
    currentTree: current,
    expandedPaths: new Set(['notes/Work']),
    pendingPath: 'notes/Work/Missing.md',
    loadPage: h.loadPage,
    pageSize: 1,
  });

  assert.equal(result.targetMissing, true);
  assert.equal(result.targetPath, null);
  assert.deepEqual([...result.expandedPaths], []);
  assert.equal(h.calls.filter((call) => call.path === 'notes').length, 2, 'both pages are exhausted before absence is accepted');
});

test('a request failure rejects the draft instead of returning a partial tree', async () => {
  const current = loadedNode('notes', [note('notes/A.md', 1), note('notes/C.md', 3)], { hasMore: true });
  const h = harness({ notes: [note('notes/A.md', 1), note('notes/B.md', 2), note('notes/C.md', 3)] }, { pageSize: 1 });
  h.fail(new Error('HTTP 500'));

  await assert.rejects(() => buildSidebarTree({ currentTree: current, loadPage: h.loadPage, pageSize: 1 }), /HTTP 500/);
  assert.equal(h.calls.length, 1);
});

test('raw cursor and raw count advance independently of deduped children', async () => {
  const current = loadedNode('notes', [note('notes/A.md', 1), note('notes/B.md', 2), note('notes/C.md', 3)], { hasMore: true, rawCount: 4 });
  const calls = [];
  const pages = [
    { children: [note('notes/A.md', 1), note('notes/B.md', 2)], next_cursor: 'c1', hasMore: true },
    { children: [note('notes/A.md', 1), note('notes/C.md', 3)], next_cursor: 'c2', hasMore: true },
  ];
  const loadPage = async (path, options) => {
    calls.push({ path, ...options });
    const page = pages[calls.length - 1];
    return {
      path, name: 'notes', is_dir: true, children: page.children.map(pageNode), children_loaded: true,
      children_has_more: page.hasMore, children_total: 5, next_cursor: page.next_cursor,
    };
  };

  const result = await buildSidebarTree({ currentTree: current, loadPage, pageSize: 2 });

  assert.equal(calls.length, 2);
  assert.equal(calls[1].cursor, 'c1');
  assert.equal(calls[1].offset, 0);
  assert.equal(result.tree.children.length, 3);
  assert.equal(result.tree.children_raw_count, 4);
  assert.equal(result.tree.children_cursor, 'c2');
});

test('cancellation stops the draft between pages', async () => {
  const current = loadedNode('notes', [note('notes/A.md', 1), note('notes/C.md', 3)], { hasMore: true, rawCount: 4 });
  const h = harness({
    notes: [note('notes/A.md', 1), note('notes/B.md', 2), note('notes/C.md', 3), note('notes/D.md', 4)],
  }, { pageSize: 1 });
  let cancelled = false;
  const loadPage = async (path, options) => {
    const page = await h.loadPage(path, options);
    cancelled = true;
    return page;
  };

  await assert.rejects(() => buildSidebarTree({
    currentTree: current,
    loadPage,
    pageSize: 1,
    isCancelled: () => cancelled,
  }), /cancelled/i);
  assert.equal(h.calls.length, 1);
});

test('a repeated cursor fails closed instead of spinning', async () => {
  const current = loadedNode('notes', [note('notes/A.md', 1), note('notes/C.md', 3)], { hasMore: true, rawCount: 4 });
  const loadPage = async (path) => ({
    path, name: 'notes', is_dir: true, children: [pageNode(note('notes/A.md', 1))], children_loaded: true,
    children_has_more: true, children_total: 5, next_cursor: 'same',
  });

  await assert.rejects(() => buildSidebarTree({ currentTree: current, loadPage, pageSize: 1 }), /cursor|progress/i);
});
