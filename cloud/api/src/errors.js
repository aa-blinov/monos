// Every API error answers with the same JSON shape: { detail, code }.
// CloudError carries an HTTP status plus a stable machine-readable code, and
// errorHandler maps it — and any unexpected failure — onto that shape without
// ever echoing stacks, secrets, or local paths back to the client.

export class CloudError extends Error {
  constructor(status, code, detail) {
    super(detail);
    this.name = 'CloudError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof CloudError) {
    if (err.status >= 500) {
      req?.app?.locals?.logError?.(err, req, err.status, err.code);
    }
    res.status(err.status).json({ detail: err.detail, code: err.code });
    return;
  }
  // body-parser failures can quote request bodies inside err.message, so they
  // get fixed, safe messages instead of the original error text.
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ detail: 'Request body must be valid JSON', code: 'invalid_json' });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ detail: 'Request body is too large', code: 'payload_too_large' });
    return;
  }
  req?.app?.locals?.logError?.(err, req, 500, 'internal_error');
  res.status(500).json({ detail: 'Internal server error', code: 'internal_error' });
}
