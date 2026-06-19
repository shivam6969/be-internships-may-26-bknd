import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getFreePort, waitForHealth, postStatus, teardown } from './helpers.js';

test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'signals-rl1-'));
  const dbPath = path.join(dir, 'signals.db');
  const port = await getFreePort();
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: String(port), RATE_LIMIT_PER_MIN: '5', DATABASE_URL: dbPath },
  });

  try {
    const base = `http://localhost:${port}`;
    await waitForHealth(base);

    
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const code = await postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'u1', type: 'note', payload: String(i) },
      });
      statuses.push(code);
    }
    const counts = statuses.reduce((acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc), {});
    assert.ok(counts[200] >= 5, `expected >=5 200s, got statuses=${statuses}`);
    assert.ok(counts[429] >= 1, `expected >=1 429, got statuses=${statuses}`);
  } finally {
    await teardown(proc, dir);
  }
});
