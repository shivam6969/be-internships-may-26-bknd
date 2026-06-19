import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {getFreePort, waitForHealth, postJson, getJson, teardown } from './helpers.js';

// set a high failure rate to really put the retry logic through its paces
// even with a 30% failure rate, the test should complete in a reasonable 
// time since the retry logic has exponential backoff.
const DB_FAIL_RATE = '0.3';

test('db failure: high DB_FAIL_RATE still succeeds via retry, no duplicates on retry', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'signals-fail-'));
  const dbPath = path.join(dir, 'signals.db');
  const port = await getFreePort();
  const proc = spawn('node', ['src/server.js'], {
    env: {
      ...process.env,
      API_KEY: 'k',
      PORT: String(port),
      DATABASE_URL: dbPath,
      RATE_LIMIT_PER_MIN: '1000',
      DB_FAIL_RATE,
    },
  });

  try {
    const base = `http://localhost:${port}`;
    await waitForHealth(base);

    
    const idem = 'flaky-key';

    // Fire several "retries of the same logical request" concurrently, the
    // way a real client would after seeing a timeout/503.
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        postJson(`${base}/v1/signals`, {
          headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
          body: { userId: 'flaky-user', type: 'note', payload: 'x' },
        })
      )
    );

    for (const r of results) {
      assert.ok(r.id, `expected a successful response with an id, got ${JSON.stringify(r)}`);
    }
    const ids = new Set(results.map((r) => r.id));
    assert.equal(ids.size, 1, 'retried/concurrent requests with same idempotency key must resolve to one row');

    const list = await getJson(`${base}/v1/signals?userId=flaky-user&limit=50`, { 'x-api-key': 'k' });
    assert.equal(list.items.length, 1, 'no duplicate rows should exist after retries');
  } finally {
    await teardown(proc, dir);
  }
});
