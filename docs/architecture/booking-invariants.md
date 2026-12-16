# Booking invariants, concurrency and failure recovery

This is the most important document in the repository. Any change to `inventory`, `booking` or
`payments` must keep every invariant below, and must come with a test that would fail if it broke.

## 1. Invariants (must hold at every commit, under any interleaving or crash)

| #   | Invariant                                                                                                       | Enforced by                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| I1  | A seat is never occupied by two **active** allocations (`HELD`/`CONFIRMED`) on overlapping segments of one run. | **DB exclusion constraint** on `seat_allocations` (backstop) + allocation lock |
| I2  | A booking is `CONFIRMED` only if a payment for its full amount has `SUCCEEDED`.                                 | Confirm path in one tx: lock booking → verify payment → flip state             |
| I3  | Every `CONFIRMED` passenger has exactly one `CONFIRMED` allocation; cancelled/expired ones have none active.    | Same tx updates booking, passengers and allocations; integration tests         |
| I4  | Money taken is always either backing a confirmed booking or being refunded: never silently kept.                | Late-payment path + reconciler; `refunds` rows created in the same tx          |
| I5  | Σ(refunds not `FAILED`) ≤ captured amount for a payment intent.                                                 | Lock payment intent row `FOR UPDATE` before inserting a refund; CHECK          |
| I6  | A client retrying a mutation with the same `Idempotency-Key` never creates a second effect.                     | `idempotency_keys` row completed **in the same tx** as the effect              |
| I7  | A provider webhook processed twice has the effect of processing it once.                                        | `payment_webhook_inbox` unique `(provider, provider_event_id)`; state guards   |
| I8  | State transitions follow the state machines in §3 only; no transition skips a state.                            | Conditional `UPDATE … WHERE status = :expected`; pure transition functions     |
| I9  | Expiry is decided by **one clock**: Postgres `now()`. App server clocks are never compared with DB timestamps.  | Convention + review                                                            |
| I10 | Every committed state change that others must react to emits an outbox event **in the same transaction**.       | `outbox_events` insert inside the use-case tx                                  |

Amounts are integer minor units (paise). Timestamps are `timestamptz` (UTC); service dates are
`date` interpreted in the origin station's timezone.

## 2. Segment-based seat inventory

A train run has ordered stops `1..n`. A journey from stop `i` to stop `j` (`i < j`) occupies the
half-open segment range `[i, j)`. One seat can be sold A→B and later B→C because `[1,2)` and `[2,3)`
don't overlap. An allocation stores `segment int4range` and I1 is a Postgres exclusion constraint:

```sql
EXCLUDE USING gist (run_seat_id WITH =, segment WITH &&) WHERE (status IN ('HELD','CONFIRMED'))
```

## 3. State machines

**Booking**

```
            ┌────────── user abandons ──────────► ABANDONED
            │
  (create) HELD ── payment SUCCEEDED + allocations still HELD ──► CONFIRMED ──► PARTIALLY_CANCELLED ──► CANCELLED
            │                                                       │                                   ▲
            └── hold expired (sweeper) ──► EXPIRED                   └──────── cancel all ───────────────┘
                                             │
                         late payment ───────┴──► re-allocate OK → CONFIRMED  |  else → refund (stays EXPIRED)
```

**Seat allocation:** `HELD → CONFIRMED → RELEASED` or `HELD → RELEASED`. A `RELEASED` row is never
reused; re-holding a seat inserts a new row. The rows are the audit trail.

**Payment intent:** `CREATED → PENDING → SUCCEEDED | FAILED`; `CREATED → FAILED` (couldn't reach
provider and the reconciler confirms nothing was charged). `SUCCEEDED` is terminal for the intent;
refunds are separate rows.

**Refund:** `PENDING → SUCCEEDED | FAILED`. `FAILED` raises an operator alert. It never disappears.

## 4. Concurrency-safe allocation (holds)

`inventory.holdSeats(tx, …)` runs inside the caller's transaction (READ COMMITTED):

1. `SELECT pg_advisory_xact_lock(hashtextextended('alloc:' || run_id || ':' || class, 0))`.
   This serializes allocators for one (run, class) and avoids herd conflicts on the last seats.
   Other runs and classes proceed in parallel. The lock is released automatically at COMMIT/ROLLBACK.
2. Lazily release expired holds for that run/class (lock them `ORDER BY id` first, then update,
   re-checking `status = 'HELD'`, so this never deadlocks with a confirm of the same booking):
   `UPDATE seat_allocations SET status='RELEASED', released_reason='HOLD_EXPIRED' WHERE … status='HELD' AND expires_at <= now()`.
3. Pick `n` free seats: run seats of the class with `NOT EXISTS` an active allocation overlapping the
   segment, ordered by berth preference and then adjacency (same coach first).
4. Insert `HELD` allocations with `expires_at = now() + hold_ttl`.
5. If fewer than `n` seats are free, raise `SeatsUnavailable` and the whole transaction rolls back.
   Partial holds are never committed.

The exclusion constraint makes I1 hold **even if a future code path forgets the lock**. A violation
(`23P01`) is mapped to `SeatsUnavailable`, never a 500.

Why not `SERIALIZABLE` everywhere: it works, but retries under contention (exactly the "last seats on
a popular train" case) are wasteful and hard to reason about. One explicit lock per (run, class)
plus a hard DB constraint is simpler and observable (`pg_locks`).

Why not Redis locks for seats: a Redis lock can be lost (failover, eviction, a GC pause past TTL)
while Postgres still commits. Correctness must live where the data lives.

### Lock ordering (prevents deadlocks)

Exception by construction: `createBooking` inserts the new booking row _before_ `holdSeats` takes
the advisory lock (allocations reference the booking). An uncommitted new row is invisible to
other transactions, so nobody can wait on it and no cycle can form.

Always acquire in this order, and skip what you don't need:

```
advisory alloc lock (run, class) → bookings row → seat_allocations rows → payment_intents row → refunds
```

Sorted order inside a level (e.g. lock allocation rows `ORDER BY id`). The DB session has
`lock_timeout=3s` and `statement_timeout=5s`, so a deadlock or long wait fails fast instead of
piling up.

## 5. Temporary holds and expiry

- Hold TTL default 10 minutes (`SEAT_HOLD_TTL_SECONDS`). `bookings.hold_expires_at` mirrors the
  allocations' `expires_at`, so the UI can show a countdown.
- Expiry is **state-driven, not timer-driven**. The worker's sweeper (`booking-hold-expiry`,
  every 15 s) repeatedly runs a transaction that locks **one** overdue booking
  (`… WHERE status='HELD' AND hold_expires_at <= now() ORDER BY hold_expires_at LIMIT 1 FOR UPDATE SKIP LOCKED`),
  moves it to `EXPIRED`, releases its allocations and emits `BookingExpired`. One booking per
  transaction is deliberate: a transaction holding several bookings' allocation rows could
  deadlock with an allocator lazily releasing the same rows in id order. Idempotent; many
  sweepers can run concurrently.
- A BullMQ delayed job at exact expiry may be added as an optimisation. The sweeper remains the
  guarantee, and losing Redis loses nothing.
- Allocation (step 2 above) also releases expired holds lazily, so availability never waits for
  the sweeper.

## 6. Payments and reconciliation

1. **Initiate** (`POST /bookings/:id/payments`, idempotent): in a tx, lock booking, require `HELD`
   and `hold_expires_at > now()`, insert `payment_intents(CREATED, amount = booking total)`. Commit.
2. **Call provider outside any tx**, using our intent id as the provider-side idempotency key. On
   success, store `provider_ref` and move to `PENDING`. On timeout, leave it: the reconciler
   resolves it.
3. **Webhook**: verify signature → `INSERT INTO payment_webhook_inbox … ON CONFLICT DO NOTHING`
   (dedupe, I7) → respond 200 fast → process in the worker. Never trust webhook amounts without
   comparing to the intent.
4. **Reconciler** (worker, every minute): intents in `CREATED`/`PENDING` older than
   `PAYMENT_RECONCILE_AFTER_SECONDS` → query the provider by our id → apply the same transition
   function the webhook uses. Webhooks are an optimisation and the reconciler is the guarantee.
5. **Apply success** (single tx): lock booking → lock intent → if intent already `SUCCEEDED`, no-op
   → mark `SUCCEEDED` → then:
   - booking `HELD` and its allocations still `HELD` → `inventory.confirm(tx)` → booking
     `CONFIRMED` → outbox `BookingConfirmed`.
   - otherwise (**late payment**: expired or abandoned) → **in a new transaction that takes the
     (run, class) advisory lock before re-locking the booking** (lock order), try `inventory.holdSeats` for the same
     journey and confirm immediately. If no seats are free, insert a full `refunds(PENDING)` row
     with reason `LATE_PAYMENT_NO_INVENTORY` → outbox `RefundRequested`. (I4)
6. Amount or currency mismatch → do not confirm; flag the intent for manual review and alert.

## 7. Idempotency (client → API)

All non-GET endpoints that create effects require an `Idempotency-Key` header (UUID).

1. Short tx: `INSERT idempotency_keys(scope=user_id+route, key, request_hash, status='IN_PROGRESS', locked_until=now()+30s)`.
   - If a row exists with `COMPLETED` and the same hash → replay the stored response.
   - Same key, different hash → `422 IDEMPOTENCY_KEY_REUSED`.
   - `IN_PROGRESS` and not past `locked_until` → `409 REQUEST_IN_PROGRESS` (client retries later).
     Past `locked_until`, the previous attempt crashed before commit, so the key is re-claimed.
2. The business tx sets `status='COMPLETED', response=…` **in the same commit** as the effect.
   A crash before commit leaves no effect, so a retry is safe. A crash after commit is replayed.

Outbound idempotency: every provider call carries a stable key derived from our row id
(`payment_intents.id`, `refunds.id`).

## 8. Cancellation and refunds

- Per-passenger cancellation of a `CONFIRMED` booking (idempotent). One tx: lock booking → lock the
  passengers' allocations → passengers `CANCELLED`, allocations `RELEASED` (the seats are immediately
  sellable) → refund amount from `domain/cancellation-policy.ts`, a **pure function** of fare, class
  and time-to-departure (fully unit-tested) → lock intent → check I5 → insert `refunds(PENDING)` →
  booking `PARTIALLY_CANCELLED`/`CANCELLED` → outbox `RefundRequested`.
- Refund executor (worker) calls the provider with `refunds.id` as the idempotency key. Retries with
  backoff. After N failures it marks `FAILED` and alerts; the row stays visible to operators.
- Cancellation after departure is rejected. Run-level cancellation by an operator (full refunds for
  everyone) is a separate admin flow (milestone M9).

## 9. Failure recovery matrix

| Crash / failure point                     | State left behind                                              | Recovery                                                                                                                                                                                                           |
| ----------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| During hold tx                            | Nothing (rollback)                                             | Client retries with same key                                                                                                                                                                                       |
| After hold, user disappears               | Booking `HELD`                                                 | Sweeper → `EXPIRED`, seats released                                                                                                                                                                                |
| After intent insert, before provider call | Intent `CREATED`, no `provider_ref`                            | Reconciler queries provider by our id; not found → `FAILED`                                                                                                                                                        |
| Provider charged, webhook lost            | Intent `PENDING`                                               | Reconciler → success path                                                                                                                                                                                          |
| Webhook delivered twice / concurrently    | Inbox dedupe + `FOR UPDATE` + state guard                      | Second is a no-op                                                                                                                                                                                                  |
| Payment succeeds after hold expired       | Intent `SUCCEEDED`, booking `EXPIRED`                          | Late-payment path: re-allocate or refund                                                                                                                                                                           |
| Refund provider call fails                | Refund `PENDING`                                               | Executor retries; eventually `FAILED` + alert                                                                                                                                                                      |
| Redis lost                                | Cache, rate limits, and relayed-but-unconsumed event jobs gone | Periodic tasks (sweepers, reconcilers) are DB-driven and unaffected; unrelayed events stay in `outbox_events`; replay the window with `pnpm --filter @railway/api events:requeue -- <ISO time>` (consumers dedupe) |
| Worker down for an hour                   | Holds past expiry still `HELD`                                 | Allocation releases lazily; sweeper catches up on restart                                                                                                                                                          |
| Outbox relay crashes mid-batch            | Some events published, not marked                              | At-least-once: consumers must be idempotent (dedupe by event id)                                                                                                                                                   |
| Event handler keeps failing               | BullMQ job in failed set (kept 7 days)                         | Retried with backoff (10 attempts), logged as error; fix and retry the job or requeue the window                                                                                                                   |

**Rule:** event delivery is a fast path, never the only path. Any reaction whose absence would break
an invariant (confirming a paid booking, executing a refund, releasing an expired hold) must also
be reached by a DB-driven periodic task.

## 10. Required tests for this area

- **Concurrency:** with K seats left, fire M ≫ K parallel `holdSeats` calls (separate connections).
  Exactly K succeed, there's no I1 violation, and `SeatsUnavailable` is raised for the rest.
- **Segments:** A→B and B→C on the same seat both succeed. A→C then B→D conflict.
- **Constraint backstop:** inserting an overlapping active allocation directly, without the lock,
  fails with `23P01`.
- **Race:** sweeper vs payment success on a booking at the expiry boundary ends in exactly one
  consistent outcome (confirmed, or expired + refund).
- **Idempotency:** the same key replayed sequentially and concurrently produces one effect.
- **Webhook:** duplicate and out-of-order events (FAILED after SUCCEEDED) don't regress state.
- **Refunds:** total never exceeds captured, including under concurrent cancellations of different
  passengers.
