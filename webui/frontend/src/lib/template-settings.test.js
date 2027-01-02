import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { get } from 'svelte/store';
import {
  customNoteTemplates, deleteCustomTemplate, hiddenLibraryTemplateIds, hideLibraryTemplate, loadTemplateSettings,
  normalizeCustomTemplate, saveCustomTemplate, showLibraryTemplate,
} from './template-settings.js';
import { configureVaultRuntime } from './vault/runtime.js';

test('normalizeCustomTemplate trims fields, normalizes tags, and assigns stable defaults', () => {
  const tpl = normalizeCustomTemplate({
    title: '  Weekly Note  ',
    description: '  Summary  ',
    category: '  Work ',
    tags: '#plan, q1 , #review',
    content: '# {{title}}\n\n  ',
  });
  assert.equal(tpl.title, 'Weekly Note');
  assert.equal(tpl.description, 'Summary');
  assert.equal(tpl.category, 'Work');
  assert.deepEqual(tpl.tags, ['plan', 'q1', 'review']);
  assert.equal(tpl.content, '# {{title}}');
  assert.ok(tpl.id.startsWith('custom-'));
});

test('template-settings stays decoupled from the built-in note-templates catalog', () => {
  const src = fs.readFileSync(new URL('./template-settings.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /note-templates/);
});

test('a template saved after a failed load does not replace the stored ones, and one that was not stored is undone', async () => {
  const stored = { customTemplates: [{ id: 'a', title: 'Old' }], hiddenLibraryTemplateIds: ['x'] };
  let down = true;
  let refusePut = false;
  const puts = [];
  configureVaultRuntime({
    capabilities: ['templates'],
    adapter: {
      requireCapability() {},
      async cloudGet() { if (down) throw new Error('down'); return stored; },
      async cloudPut(_url, body) { if (refusePut) throw new Error('refused'); puts.push(body); },
    },
  });
  await loadTemplateSettings();
  await assert.rejects(saveCustomTemplate({ id: 'b', title: 'New' }), /down/);
  assert.deepEqual(puts, []);

  down = false;
  await saveCustomTemplate({ id: 'b', title: 'New' });
  assert.deepEqual(puts.map((body) => [body.customTemplates.map((t) => t.id), body.hiddenLibraryTemplateIds]), [[['b', 'a'], ['x']]]);

  refusePut = true;
  await assert.rejects(hideLibraryTemplate('y'), /refused/);
  await assert.rejects(deleteCustomTemplate('a'), /refused/);
  assert.deepEqual([...get(hiddenLibraryTemplateIds)], ['x']);
  assert.deepEqual(get(customNoteTemplates).map((t) => t.id), ['b', 'a']);
  refusePut = false;
  await showLibraryTemplate('x');
  assert.deepEqual(puts.at(-1).hiddenLibraryTemplateIds, []);
});
