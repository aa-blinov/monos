import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCAL_EMBEDDING_DIMS,
  LOCAL_EMBEDDING_MODEL,
  computeEmbedding,
  computeLocalEmbedding,
  cosineSimilarity,
  fuzzyTrigramSimilarity,
  stemToken,
} from './semantic.js';

test('semantic engine matches bilingual RU/EN synonyms and stems', () => {
  assert.equal(stemToken('машины'), 'машин');
  assert.equal(stemToken('meetings'), 'meet');

  const autoNote = computeLocalEmbedding('Поехал на авто на СТО сделать ремонт двигателя');
  const carQuery = computeLocalEmbedding('car mechanic repair');
  const recipeNote = computeLocalEmbedding('Рецепт пасты с томатами и базиликом');

  assert.equal(autoNote.length, LOCAL_EMBEDDING_DIMS);
  assert.ok(cosineSimilarity(autoNote, carQuery) > cosineSimilarity(recipeNote, carQuery));
  assert.ok(fuzzyTrigramSimilarity('контракт', 'контракты на поставку') > 0.7);
});

test('computeEmbedding uses external endpoint when valid and falls back to local-v1', async () => {
  const local = await computeEmbedding('project plan');
  assert.equal(local.model, LOCAL_EMBEDDING_MODEL);
  assert.equal(local.dims, LOCAL_EMBEDDING_DIMS);

  const ext = await computeEmbedding('project plan', {
    embeddingUrl: 'https://embed.test/v1',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ model: 'ext-1', data: [{ embedding: Array(16).fill(0.25) }] }),
    }),
  });
  assert.equal(ext.model, 'ext-1');
  assert.equal(ext.dims, 16);

  const fallback = await computeEmbedding('project plan', {
    embeddingUrl: 'https://embed.test/v1',
    fetchImpl: async () => { throw new Error('offline'); },
  });
  assert.equal(fallback.model, LOCAL_EMBEDDING_MODEL);
});
