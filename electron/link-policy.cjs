// Where a link pressed inside the app goes.
//
// Notes, help and the sign-in card hold links to the outside world. A window of the app answers for what it
// shows: the GitHub sign-in page inside a window with the app's own traffic lights looks like the app asking for
// a password, and the address bar that would say otherwise is not there. So the outside opens in the browser the
// person already trusts, and the app keeps only its own pages.
//
// The rules are here, apart from the window code, because every window has to obey them and a window that forgot
// them is exactly how github.com ended up as a child window of Settings.
//
//   own page   → the window may open it (the print view), navigation stays
//   http(s)    → the system browser
//   mailto     → the mail app
//   anything   → nothing at all
//
// A scheme outside the list (javascript:, file:, data:) is refused without asking the system either: the address
// came from a note, and a note is text, not a program.

const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

function parse(targetUrl) {
  try {
    return new URL(targetUrl);
  } catch {
    return null;
  }
}

function sameOrigin(parsed, appOrigin) {
  if (!appOrigin) return false;
  try {
    return parsed.origin === new URL(appOrigin).origin;
  } catch {
    return false;
  }
}

/**
 * What to do with `targetUrl` in a window that shows `appOrigin`.
 *
 * `allow` — the window opens it or navigates to it by itself.
 * `external` — open this address in the system browser (null: nothing to open).
 */
function linkDecision(targetUrl, appOrigin) {
  const parsed = parse(targetUrl);
  if (!parsed) return { allow: false, external: null };
  if (sameOrigin(parsed, appOrigin)) return { allow: true, external: null };
  if (!EXTERNAL_SCHEMES.has(parsed.protocol)) return { allow: false, external: null };
  return { allow: false, external: parsed.href };
}

/**
 * The addresses this app answers for: its own origin, and nothing else.
 */
function isOwnPage(targetUrl, appOrigin) {
  const parsed = parse(targetUrl);
  return Boolean(parsed) && sameOrigin(parsed, appOrigin);
}

module.exports = { linkDecision, isOwnPage };
