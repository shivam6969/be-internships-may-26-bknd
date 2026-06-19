import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {getFreePort, waitForHealth, postJson, getJson, teardown } from './helpers.js';

test('idempotency: N parallel requests with same key produce exactly one row', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'signals-idem2-'));
  const dbPath = path.join(dir, 'signals.db');
  const port = await getFreePort();
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: String(port), DATABASE_URL: dbPath, RATE_LIMIT_PER_MIN: '1000' },
  });

  try {
    const base = `http://localhost:${port}`;
    await waitForHealth(base);

    
    const idem = 'concurrent-key';
    const N = 10;

    const results = await Promise.all(
      Array.from({ length: N }, () =>
        postJson(`${base}/v1/signals`, {
          headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
          body: { userId: 'concurrent-user', type: 'note', payload: 'x' },
        })
      )
    );

    const ids = new Set(results.map((r) => r.id));
    assert.equal(ids.size, 1, `expected exactly 1 distinct id, got ${[...ids]}`);

    const list = await getJson(`${base}/v1/signals?userId=concurrent-user&limit=50`, { 'x-api-key': 'k' });
    assert.equal(list.items.length, 1, 'DB should contain exactly one row despite concurrent requests');
  } finally {
    await teardown(proc, dir);
  }
});
