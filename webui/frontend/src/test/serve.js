import { vi } from 'vitest';

export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
export const refuse = (status, detail, code = 'refused') => json({ detail, code }, status);

/**
 * A server of canned answers by "METHOD /path". An answer is a body, a Response, or a function of the call.
 * Returns the calls made: `{ key, query, body }`, and `calls.of(key)` for one address.
 */
export function serve(answers) {
  const calls = [];
  calls.of = (key) => calls.filter((call) => call.key === key);
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const address = new URL(String(url), 'http://localhost');
    const call = {
      key: `${init.method || 'GET'} ${address.pathname}`,
      query: Object.fromEntries(address.searchParams),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    if (!(call.key in answers)) return refuse(404, `No answer for ${call.key}`, 'not_found');
    const answer = answers[call.key];
    const body = typeof answer === 'function' ? await answer(call) : answer;
    return body instanceof Response ? body : json(body);
  });
  return calls;
}
