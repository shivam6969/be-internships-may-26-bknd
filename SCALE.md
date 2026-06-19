# SCALE.md — Getting to 10k RPS

This document describes how the current implementation holds up and what changes
are needed to reach 10,000 requests per second reliably.

---

## Where we are now

| Concern | Current implementation | Bottleneck at scale |
|---|---|---|
| Rate limiting | SQLite atomic upsert (`INSERT … ON CONFLICT … RETURNING count`) | SQLite writer lock; one write per request |
| Idempotency | DB-level `UNIQUE` on `idempotency_key`, catch-and-fetch on conflict | Acceptable; conflicts are rare and handled atomically |
| Retry / backoff | Exponential backoff with jitter, up to 6 retries | Fine for transient spikes; not a throughput tool |
| DB | `better-sqlite3` in WAL mode, `busy_timeout = 5000` | Single file, single writer queue — not horizontally scalable |
| Process model | Single Node process per instance | Needs clustering or multiple pods |

SQLite in WAL mode serialises all writers through one process. At 10k RPS that
write queue will be the first thing that saturates, long before the network or
CPU does.

---

## The path to 10k RPS

### 1. Replace SQLite with a real database

Move to **PostgreSQL** (or CockroachDB for multi-region).

- The `INSERT … ON CONFLICT … DO UPDATE … RETURNING count` pattern in
  `db.js` maps directly to Postgres syntax — the migration is almost
  a line-for-line copy.
- Postgres handles thousands of concurrent writers; SQLite cannot.
- Use a connection pool (`pg-pool` or `pgBouncer` in transaction mode)
  with `max` sized to `(CPU cores × 2) + active I/O` per instance.

Keep the existing `UNIQUE` index on `idempotency_key` and the composite
`(user_id, window_start)` primary key on `rate_limits` — they are
already the right shape for Postgres.

### 2. Move rate-limit counters to Redis

At 10k RPS every signal write hits the DB twice: once for the rate-limit
upsert and once for the signal insert. That doubles write pressure for no
reason.

Replace `incrementRateLimit` with a Redis `INCR` + `EXPIRE` pattern:

```js
const key = `rl:${userId}:${windowStart}`;
const count = await redis.incr(key);
if (count === 1) await redis.pexpire(key, WINDOW_MS);
return count;
```

`INCR` is atomic, O(1), and Redis can sustain millions of ops/sec.
This also makes rate-limit checks truly multi-instance safe without any
DB coordination.

For idempotency key lookups you can add a short Redis cache layer in
front of Postgres (`GET` before hitting the DB) to short-circuit
duplicate requests before they reach the write path at all.

### 3. Horizontal scaling

Run **N stateless Node instances** behind a load balancer (Nginx,
AWS ALB, etc.).

- Every instance talks to the same Postgres and the same Redis — the
  shared-DB rate limit already works this way (the multi-instance test
  verifies this).
- Use `cluster` module or run multiple containers; no shared in-process
  state exists to worry about.
- Health check: `GET /healthz` is already implemented and returns fast,
  so the LB can route around unhealthy instances immediately.

### 4. Database indexes (already in place, one addition needed)

Current indexes:
- `idx_user_created` on `signals(user_id, created_at)` — covers the
  `GET /v1/signals` list query.
- `UNIQUE` on `signals(idempotency_key)` — enforces idempotency atomically.
- `PRIMARY KEY (user_id, window_start)` on `rate_limits` — covers the
  upsert lookup.

Add in Postgres:
- Partial index on `signals(idempotency_key) WHERE idempotency_key IS NOT NULL`
  to keep the index lean (rows without a key don't need to be indexed).

### 5. Periodic cleanup

`rate_limits` cleanup is currently a 1-in-100 probabilistic trigger
inside `incrementRateLimit`. That is fine for low traffic but at high
RPS it will fire hundreds of times per second and create write noise.

Replace with a **scheduled job** (a cron or a `setInterval` in one
designated worker) that deletes expired windows every few minutes.
This takes the cleanup off the hot path entirely.

### 6. Retry / backoff (current implementation is already correct)

`withRetry` in `retry.js` uses exponential backoff with full jitter and
a 6-attempt cap. This is the right shape. At 10k RPS transient failures
should be rare (Postgres is far more reliable than SQLite under load),
so the retry logic becomes a safety net rather than a routine path.

One addition: add a **circuit breaker** so that if the DB is down for
more than a few seconds the service fails fast with 503 instead of
exhausting its retry budget on every incoming request, which would cause
request pileup.

---

## Summary: what changes, what stays

| | Keep | Change |
|---|---|---|
| Idempotency pattern | `INSERT … ON CONFLICT` catch-and-fetch | Stays; move to Postgres |
| Rate limit counter | Atomic increment, shared DB | Move to Redis `INCR` |
| Retry / backoff | `withRetry` with jitter | Add circuit breaker |
| DB engine | WAL mode, atomic upserts | SQLite → Postgres + pgBouncer |
| Instances | Stateless, PORT-configurable | Add clustering / multiple pods |
| Cleanup | Probabilistic inline | Dedicated scheduled job |
| Indexes | Already correct shape | Add partial index on idem key |
