const TRANSIENT_CODES = new Set(['SQLITE_BUSY', 'SQLITE_BUSY_SNAPSHOT', 'SQLITE_LOCKED']);

function isTransient(e) {
  return !!e && (TRANSIENT_CODES.has(e.code) || e.message === 'simulated_db_failure');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// simple retry with exponential backoff and jitter, suitable for retrying transient db errors

export async function withRetry(fn, { retries = 6, baseMs = 20, maxMs = 1000 } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return fn();
    } catch (e) {
      if (!isTransient(e) || attempt >= retries) throw e;
      const cap = Math.min(maxMs, baseMs * 2 ** attempt);
      const delay = Math.random() * cap;
      await sleep(delay);
      attempt += 1;
    }
  }
}
