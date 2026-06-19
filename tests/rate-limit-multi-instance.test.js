import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {getFreePort, waitForHealth, postStatus, teardown } from './helpers.js';

test('rate limit: shared across two instances pointing at the same DB', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'signals-rl2-'));
  const dbPath = path.join(dir, 'signals.db');;
  const env = { ...process.env, API_KEY: 'k', DATABASE_URL: dbPath, RATE_LIMIT_PER_MIN: '5' };

  const portA = await getFreePort();
  const portB = await getFreePort();
  const procA = spawn('node', ['src/server.js'], { env: { ...env, PORT: String(portA) } });
  const procB = spawn('node', ['src/server.js'], { env: { ...env, PORT: String(portB) } });

  try {
    const baseA = `http://localhost:${portA}`;
    const baseB = `http://localhost:${portB}`;
    await Promise.all([waitForHealth(baseA), waitForHealth(baseB)]);

    
    const userId = 'multi-instance-user';

    // 3 to instance A, then 3 to instance B - if the limiter were per-instance
    // (the older map), each instance would individually allow all 3.
    // Since the limit is shared (5/min total), the 6th request overall must 429.
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push(
        await postStatus(`${baseA}/v1/signals`, {
          headers: { 'x-api-key': 'k' },
          body: { userId, type: 'note', payload: String(i) },
        })
      );
    }
    for (let i = 0; i < 3; i++) {
      statuses.push(
        await postStatus(`${baseB}/v1/signals`, {
          headers: { 'x-api-key': 'k' },
          body: { userId, type: 'note', payload: String(i + 3) },
        })
      );
    }

    const counts = statuses.reduce((acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc), {});
    assert.equal(counts[200] || 0, 5, `expected exactly 5 successes, got statuses=${statuses}`);
    assert.ok(counts[429] >= 1, `expected at least one 429, got statuses=${statuses}`);
  } finally {
    await teardown([procA, procB], dir);
  }
});
