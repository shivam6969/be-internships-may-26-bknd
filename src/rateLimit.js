import { incrementRateLimit } from './db.js';
import { withRetry } from './retry.js';

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

// COUNTER STORED IN SHARED DB INSTEAD OF IN MEMORY, SO THAT IT WORKS ACROSS MULTIPLE SERVER INSTANCES
export async function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
  const count = await withRetry(() => incrementRateLimit(userId, windowStart));
  const ok = count <= RATE;
  const remaining = Math.max(RATE - count, 0);
  const resetMs = windowStart + WINDOW_MS;
  return { ok, remaining, resetMs };
}
