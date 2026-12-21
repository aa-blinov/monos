// Test/development-only Mailer implementation. Raw codes intentionally exist
// only in this in-memory outbox so tests can complete invite/verify/recovery
// flows; this adapter must never be composed in production or used for logs.
export function createOutboxMailer() {
  const messages = [];

  function record(purpose, { email, code }) {
    messages.push({ purpose, email, code });
  }

  return {
    isMemoryAdapter: true,
    messages,

    sendInvite(input) {
      record('invite', input);
    },

    sendVerification(input) {
      record('verification', input);
    },

    sendRecovery(input) {
      record('recovery', input);
    },
  };
}
