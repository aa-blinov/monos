/**
 * Sequence-guarded Cloud comment preloading, URL query consumption,
 * and Yjs collaboration session teardown helpers shared by Editor and SharedFoldersView.
 */

export function consumeCommentsQueryFlag() {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get('comments') !== '1') return false;
  params.delete('comments');
  const nextQs = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash}`);
  return true;
}

export function extractOpenComments(data) {
  const list = Array.isArray(data?.comments) ? data.comments : [];
  const openList = list.filter((c) => !c.parentId && !c.resolvedAt);
  return {
    count: openList.length,
    quotes: openList.filter((c) => c.quote).map((c) => ({ id: c.id, quote: c.quote })),
  };
}

export function createCommentPreloader({ fetchComments, isCurrent, onResult, onError = () => {} }) {
  let seq = 0;

  return {
    preload(key) {
      if (!key) return Promise.resolve(null);
      const id = ++seq;
      let request;
      try {
        request = Promise.resolve(fetchComments(key));
      } catch (err) {
        request = Promise.reject(err);
      }
      return request
        .then((data) => {
          if (id !== seq || !isCurrent(key)) return null;
          const parsed = extractOpenComments(data);
          onResult(parsed);
          return parsed;
        })
        .catch(() => {
          if (id === seq && isCurrent(key)) onError();
          return null;
        });
    },
    cancel() {
      seq += 1;
    },
  };
}

export function flushAndDestroyCollab(session, getBody) {
  if (!session) return null;
  try {
    const body = getBody?.();
    if (body !== undefined && body !== null) session.flushCheckpoint(body);
  } catch { /* ignore checkpoint error during teardown */ }
  session.destroy();
  return null;
}
