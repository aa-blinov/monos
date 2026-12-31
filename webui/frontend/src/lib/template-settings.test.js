import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeCustomTemplate } from './template-settings.js';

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
