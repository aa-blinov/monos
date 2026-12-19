import { CloudError } from '../errors.js';

// Public user-shape contract for every record that can reach an authenticated
// response or a session. A well-formed record has string id/email/role and a
// verifiedAt that is either null (unverified) or an integer. The integer check
// deliberately accepts 0, negative, and future values (the prior ruling): only
// non-integer verifiedAt — undefined, strings, fractions, NaN — is malformed.
// JSON would silently drop an undefined verifiedAt or serialize NaN as null,
// so a malformed adapter record must be rejected with a fixed, leak-free server
// error before any session is issued, before req.auth is attached, and before
// the HTTP DTO is serialized — never emitted as a partial DTO.

// Returns true only for a well-formed public user shape. Internal fields such
// as passwordHash may be present; they are simply not part of the public shape.
export function isPublicUserShape(user) {
  return (
    typeof user === 'object' &&
    user !== null &&
    typeof user.id === 'string' &&
    typeof user.email === 'string' &&
    typeof user.role === 'string' &&
    (user.verifiedAt === null || Number.isInteger(user.verifiedAt))
  );
}

// Returns true only when the record is well-formed AND verified (integer
// verifiedAt). Used where a session or verified-only action is gated on the
// record actually being verified, so a malformed verifiedAt can never count as
// verified.
export function isVerifiedUserShape(user) {
  return isPublicUserShape(user) && Number.isInteger(user.verifiedAt);
}

// Returns the record when it is well-formed; otherwise throws a fixed,
// leak-free CloudError. The record and its fields are never echoed into the
// error detail.
export function assertPublicUserShape(user) {
  if (!isPublicUserShape(user)) {
    throw new CloudError(500, 'invalid_user_record', 'User record is malformed');
  }
  return user;
}
