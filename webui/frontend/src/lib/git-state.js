// Состояние git на экране, а не только в настройках.
//
// Человек, который переводит рабочие заметки в приложение, ищет подтверждение, что правка
// ушла в репозиторий. До этого состояния пришлось бы открыть «Настройки → Данные», где его
// нет в момент работы. Здесь один ответ сервера превращается в короткое состояние, которое
// показывают подвал заметки и боковая панель.
import { writable } from 'svelte/store';

/**
 * @typedef {{ kind: 'unknown'|'none'|'clean'|'dirty'|'conflict'|'error', branch: string,
 *   unsent: number, ahead: number, lastSync: string|null }} GitState
 */

/** @type {import('svelte/store').Writable<GitState>} */
export const gitState = writable({ kind: 'unknown', branch: '', unsent: 0, ahead: 0, lastSync: null });

/**
 * Ответ `/api/git/status` в одно состояние. `none` — репозитория ещё нет: это обычное
 * состояние первого дня, а не ошибка, и говорить о нём надо иначе.
 *
 * @param {any} answer
 * @returns {GitState}
 */
export function describeGitState(answer) {
  if (!answer || !answer.initialized) {
    return { kind: 'none', branch: '', unsent: 0, ahead: 0, lastSync: null };
  }
  const unsent = Array.isArray(answer.unsent) ? answer.unsent.length : 0;
  const kind = answer.status === 'conflict' ? 'conflict' : unsent > 0 ? 'dirty' : 'clean';
  return {
    kind,
    branch: answer.current_branch || '',
    unsent,
    ahead: Number(answer.ahead) || 0,
    lastSync: answer.last_sync || null,
  };
}

/** Перечитать состояние. Молчаливая ошибка: без связи состояние просто остаётся прежним. */
export async function refreshGitState(fetchImpl = fetch) {
  try {
    const response = await fetchImpl('/api/git/status');
    if (!response.ok) throw new Error(String(response.status));
    const state = describeGitState(await response.json());
    gitState.set(state);
    return state;
  } catch {
    gitState.set({ kind: 'unknown', branch: '', unsent: 0, ahead: 0, lastSync: null });
    return null;
  }
}

/**
 * Короткая подпись для подсказки: «ветка main, есть изменения, последняя синхронизация…».
 * Части идут через запятую, а не через точку: точка читается как конец фразы.
 *
 * @param {GitState} state
 * @param {object} texts блок `settings` строк интерфейса
 * @param {(iso: string|number|Date) => string} [formatTime]
 * @returns {string}
 */
export function gitStateTooltip(state, texts, formatTime) {
  if (!state || state.kind === 'unknown') return '';
  if (state.kind === 'none') return texts.repoNotSet;
  const parts = [];
  if (state.branch) parts.push(texts.repoBranch(state.branch));
  if (state.kind === 'conflict') parts.push(texts.conflict);
  else parts.push(state.unsent > 0 ? texts.repoUnsent(state.unsent) : texts.repoClean);
  if (state.ahead > 0 && texts.ahead) parts.push(texts.ahead(state.ahead));
  parts.push(state.lastSync ? texts.lastSync(formatTime ? formatTime(state.lastSync) : state.lastSync) : texts.repoNeverSynced);
  return parts.join(', ');
}
