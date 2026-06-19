import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getFreePort, waitForHealth, postJson, teardown } from './helpers.js';

test('idempotency returns same resource for same key', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'signals-idem1-'));
  const dbPath = path.join(dir, 'signals.db');
  const port = await getFreePort();
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: String(port), DATABASE_URL: dbPath },
  });

  try {
    const base = `http://localhost:${port}`;
    await waitForHealth(base);

    
    const idem = 'same-key';

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });

    assert.equal(a.id, b.id);
    assert.equal(a.idempotencyKey, b.idempotencyKey);
  } finally {
    await teardown(proc, dir);
  }
});
