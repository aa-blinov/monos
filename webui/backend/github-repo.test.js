import assert from 'node:assert/strict';
import test from 'node:test';
import { createRepoBody, createRepoFailure, repoNameFromTitle } from './github-repo.js';

test('a repository name is what GitHub accepts, made from what the person typed', () => {
  assert.equal(repoNameFromTitle('My Notes'), 'my-notes');
  assert.equal(repoNameFromTitle('  Notes   of   2026  '), 'notes-of-2026');
  assert.equal(repoNameFromTitle('notes.app'), 'notes.app');
  assert.equal(repoNameFromTitle('...dashes---here...'), 'dashes-here');
  assert.equal(repoNameFromTitle('Мои заметки'), 'monos-notes');
  assert.equal(repoNameFromTitle(''), 'monos-notes');
  assert.equal(repoNameFromTitle('!!!', 'notes-folder'), 'notes-folder');
  assert.equal(repoNameFromTitle('a'.repeat(300)).length, 100);
});

test('the new repository is private and has no first commit of its own', () => {
  assert.deepEqual(createRepoBody('My Notes'), {
    name: 'my-notes',
    private: true,
    auto_init: false,
    description: 'Notes, saved by Monos',
  });
  assert.equal(createRepoBody('notes', { description: 'x' }).description, 'x');
});

test('a refusal says which permission is missing, or which name is taken', () => {
  assert.equal(createRepoFailure(401, {}).code, 'bad_token');
  assert.equal(createRepoFailure(403, {}).code, 'token_cannot_create');
  assert.match(createRepoFailure(403, {}).message, /Administration/);
  assert.equal(createRepoFailure(422, { errors: [{ code: 'already_exists' }] }).code, 'repo_exists');
  assert.equal(createRepoFailure(422, { errors: [{ code: 'already_exists' }] }).status, 409);
  assert.equal(createRepoFailure(422, { message: 'name is invalid' }).code, 'invalid_repo_name');
  assert.match(createRepoFailure(422, { message: 'name is invalid' }).message, /name is invalid/);
  assert.equal(createRepoFailure(500, {}).code, 'github_unexpected');
});
