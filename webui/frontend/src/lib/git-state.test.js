import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { describeGitState, gitState, gitStateTooltip, refreshGitState } from './git-state.js';

const texts = {
  repoNotSet: 'репозитория ещё нет',
  repoBranch: (branch) => `ветка ${branch}`,
  repoUnsent: (count) => `${count} правок не ушло`,
  repoClean: 'всё в репозитории',
  repoNeverSynced: 'ещё не синхронизировали',
  lastSync: (value) => `последняя синхронизация ${value}`,
  conflict: 'конфликт',
  ahead: (count) => `↑ ${count}`,
};

test('репозитория нет — это состояние «none», а не ошибка', () => {
  assert.equal(describeGitState({ initialized: false }).kind, 'none');
  assert.equal(describeGitState(null).kind, 'none');
});

test('чисто и грязно различаются по списку неотправленного', () => {
  assert.equal(describeGitState({ initialized: true, status: 'clean', unsent: [] }).kind, 'clean');
  assert.equal(describeGitState({ initialized: true, unsent: ['notes/A.md'] }).kind, 'dirty');
  assert.equal(describeGitState({ initialized: true, unsent: ['a', 'b'] }).unsent, 2);
});

test('конфликт важнее неотправленного: о нём и говорят', () => {
  assert.equal(describeGitState({ initialized: true, status: 'conflict', unsent: ['a'] }).kind, 'conflict');
});

test('подсказка перечисляет ветку, состояние и время через запятую', () => {
  const state = describeGitState({ initialized: true, unsent: ['a'], current_branch: 'main', last_sync: '2026-11-30T10:00:00Z' });
  assert.equal(
    gitStateTooltip(state, texts, () => 'сегодня в 10:00'),
    'ветка main, 1 правок не ушло, последняя синхронизация сегодня в 10:00',
  );
  assert.ok(!gitStateTooltip(state, texts, () => 'сегодня').endsWith('.'));
});

test('подсказка про конфликт называет конфликт, а не число правок', () => {
  const state = describeGitState({ initialized: true, status: 'conflict', current_branch: 'main' });
  assert.match(gitStateTooltip(state, texts, (v) => v), /конфликт/);
  assert.doesNotMatch(gitStateTooltip(state, texts, (v) => v), /правок не ушло/);
});

test('подсказки нет, пока состояние неизвестно', () => {
  assert.equal(gitStateTooltip({ kind: 'unknown' }, texts), '');
});

test('refreshGitState кладёт ответ сервера в стор', async () => {
  await refreshGitState(async () => ({ ok: true, json: async () => ({ initialized: true, current_branch: 'work', unsent: [] }) }));
  assert.equal(get(gitState).kind, 'clean');
  assert.equal(get(gitState).branch, 'work');
});

test('упавший запрос не бросает, а оставляет состояние неизвестным', async () => {
  await refreshGitState(async () => ({ ok: false, json: async () => ({}) }));
  assert.equal(get(gitState).kind, 'unknown');
  await refreshGitState(async () => { throw new Error('офлайн'); });
  assert.equal(get(gitState).kind, 'unknown');
});
