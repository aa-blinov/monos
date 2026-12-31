/**
 * One FIFO for visible tree mutations and refreshes. A refresh already in flight never overlaps another build;
 * requests arriving during it share one queued rerun. Synchronous intents invalidate the draft before commit.
 */
export function createSidebarMutationQueue({ capture, build, commit, onError = () => {} } = {}) {
  if (typeof capture !== 'function' || typeof build !== 'function' || typeof commit !== 'function') {
    throw new TypeError('capture, build and commit are required');
  }

  const pending = [];
  let active = null;
  let queuedRefresh = null;
  let destroyed = false;
  let revision = 0;
  let nextRunId = 0;

  function cancelled() {
    return { cancelled: true };
  }

  function invalidate() {
    if (!destroyed) revision += 1;
  }

  function isDestroyed() {
    return destroyed;
  }

  async function performRefresh(run) {
    while (!destroyed && active === run) {
      const snapshotRevision = revision;
      let snapshot;
      let result;
      try {
        snapshot = capture();
        result = await build(snapshot, {
          isCancelled: () => destroyed || active !== run || snapshotRevision !== revision,
        });
      } catch (error) {
        if (destroyed || active !== run) return cancelled();
        if (snapshotRevision !== revision && error?.message === 'Tree build cancelled') continue;
        onError(error);
        return { ok: false, error };
      }
      if (destroyed || active !== run) return cancelled();
      // Selection is recorded before its queued mutation runs. Rebuild with that newest intent instead of
      // committing a tree whose target row was never paged into the draft.
      if (snapshotRevision !== revision) continue;
      try {
        commit(result, snapshot);
      } catch (error) {
        if (destroyed || active !== run) return cancelled();
        onError(error);
        return { ok: false, error };
      }
      return { ok: true, result };
    }
    return cancelled();
  }

  function schedule() {
    if (active || destroyed) return;
    const item = pending.shift();
    if (!item) return;
    if (item.type === 'refresh' && queuedRefresh === item) queuedRefresh = null;
    const run = { id: ++nextRunId, item };
    active = run;
    Promise.resolve()
      .then(() => (item.type === 'refresh' ? performRefresh(run) : item.operation()))
      .then(item.resolve, item.reject)
      .finally(() => {
        // Destroy intentionally clears active: this identity check keeps the old run from cleaning up or
        // scheduling work that belongs to a later lifecycle.
        if (active === run) active = null;
        schedule();
      });
  }

  function enqueue(operation) {
    if (destroyed) return Promise.resolve(cancelled());
    if (typeof operation !== 'function') return Promise.reject(new TypeError('operation must be a function'));
    return new Promise((resolve, reject) => {
      pending.push({ type: 'mutation', operation, resolve, reject });
      schedule();
    });
  }

  function refresh() {
    if (destroyed) return Promise.resolve(cancelled());
    if (queuedRefresh) return queuedRefresh.promise;
    let item;
    const promise = new Promise((resolve, reject) => {
      item = { type: 'refresh', resolve, reject };
    });
    item.promise = promise;
    queuedRefresh = item;
    pending.push(item);
    schedule();
    return promise;
  }

  function refreshUnlocked() {
    if (destroyed || !active) return Promise.resolve(cancelled());
    // The public wrapper queues; this internal entry is only for a mutation that already owns the queue turn.
    return performRefresh(active);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    revision += 1;
    active = null;
    queuedRefresh = null;
    for (const item of pending.splice(0)) item.resolve(cancelled());
  }

  return { enqueue, refresh, refreshUnlocked, invalidate, isDestroyed, destroy };
}
