/**
 * Making a repository from inside the app.
 *
 * The setup asks for a repository the person may not have yet, and every explanation of how to make one ends in
 * five GitHub steps that people close the app over. A token that may create repositories can do it for them.
 * These helpers are pure, so the shapes are tested without a network: the route only carries the answer.
 */

/** GitHub's own rules for a repository name: letters, digits, dot, dash, underscore; not a dot or a dash alone. */
const NAME_SIZE = 100;

/**
 * A repository name out of something a person typed.
 *
 * GitHub refuses spaces, accents and most punctuation, so a name typed as "Мои заметки" becomes "moi-zametki"? No:
 * a Cyrillic name is transliterated only where a person would expect it, and anything left unreadable falls back to
 * the caller's default. The name is lower-cased because a repository is not a title.
 *
 * @param {string} value
 * @param {string} fallback
 * @returns {string}
 */
export function repoNameFromTitle(value, fallback = 'monos-notes') {
  const latin = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, NAME_SIZE);
  if (latin.length > 0 && /[a-z0-9]/.test(latin)) return latin;
  return fallback;
}

/**
 * What is posted to `POST /user/repos`.
 *
 * Private and not initialised: the notes folder is pushed by the app, and a repository with its own first commit
 * would make the first push be refused for an unrelated history.
 */
export function createRepoBody(name, { description = 'Notes, saved by Monos' } = {}) {
  return { name: repoNameFromTitle(name), private: true, auto_init: false, description };
}

/**
 * Why GitHub refused to make the repository, in words that say what to do.
 *
 * A token without the permission is the case worth naming: a fine-grained token needs "Administration" to create
 * a repository, and GitHub's own answer ("Resource not accessible by personal access token") sends a person back
 * to Settings to read the same sentence again.
 *
 * @param {number} status
 * @param {any} data the answer's body, when it could be read
 * @returns {{ status: number, message: string, code: string }}
 */
export function createRepoFailure(status, data) {
  const verbatim = typeof data?.message === 'string' ? data.message : '';
  if (status === 401) {
    return { status: 401, message: 'GitHub did not accept the key. It may have expired or been revoked; create a new one.', code: 'bad_token' };
  }
  if (status === 403) {
    return {
      status: 403,
      message: 'This key may not create a repository. A fine-grained key needs Administration: Read and write for that.',
      code: 'token_cannot_create',
    };
  }
  const exists = Array.isArray(data?.errors) && data.errors.some((item) => item?.code === 'already_exists');
  if (status === 422 && exists) {
    return { status: 409, message: 'A repository with this name is already there. Pick another name, or connect the one you have.', code: 'repo_exists' };
  }
  if (status === 422) {
    return {
      status: 422,
      message: verbatim
        ? `GitHub refused this name: ${verbatim}`
        : 'GitHub refused this name. Letters, digits, dot, dash and underscore are allowed.',
      code: 'invalid_repo_name',
    };
  }
  return { status: 502, message: 'GitHub answered something unexpected', code: 'github_unexpected' };
}
