# Database design

The full target DDL is in [`schema-draft.sql`](./schema-draft.sql). It was loaded into PostgreSQL 16
and probed: adjacent segments succeed, overlapping segments raise `23P01`, `RELEASED` rows don't
block, `HELD` without `expires_at` is rejected, and a second `SUCCEEDED` payment per booking is
rejected. It is **not** a migration. Each milestone turns its module's section into migrations.

## Principles

1. **Postgres is the system of record** for inventory, bookings and money. Redis holds nothing that
   can't be rebuilt from Postgres.
2. **Invariants live in constraints where possible** (`CHECK`, `UNIQUE`, partial unique indexes,
   `EXCLUDE`). Application code is the first line of defence and the database is the last.
3. **Status columns are `text` + `CHECK`**, not Postgres enums: adding a state is a simple migration
   and the value set is visible in one place.
4. **Money:** `bigint` minor units + `char(3)` currency. **Never** `numeric` in JS, never floats.
5. **Time:** `timestamptz` only. Business comparisons use DB `now()` (invariant I9).
6. **IDs:** `uuid` for rows exposed via the API (bookings, passengers, payments, refunds: not
   guessable); `bigint identity` for internal, high-volume rows (seats, allocations, events).
7. **Append-only history** where auditability matters: `seat_allocations` rows are never deleted
   or reused; `booking_events` records every transition.
8. **Snapshotting:** run inventory (`run_seats`) and passenger fares are copied at creation, so
   later catalog edits never rewrite sold inventory or charged prices.

## Table ownership

| Module      | Tables                                                                           |
| ----------- | -------------------------------------------------------------------------------- |
| `identity`  | `users`, `user_sessions`                                                         |
| `catalog`   | `stations`, `trains`, `train_stops`, `coach_layouts`, `fare_rules`, `train_runs` |
| `inventory` | `run_seats`, `seat_allocations`                                                  |
| `booking`   | `bookings`, `booking_passengers`, `booking_events`                               |
| `payments`  | `payment_intents`, `payment_webhook_inbox`, `refunds`                            |
| `platform`  | `idempotency_keys`, `outbox_events`                                              |

Only the owning module's `repository.ts` may contain SQL touching these tables.

## Key design choices

**Segment inventory via `int4range` + exclusion constraint.** The alternative, one row per
`(seat, segment)` locked with `FOR UPDATE`, needs `seats × segments` rows per run, pre-created and
kept in sync. A range per allocation is compact. The `gist` exclusion constraint expresses I1 directly
and is checked by Postgres under all concurrency. The partial `WHERE status IN ('HELD','CONFIRMED')`
lets released rows stay as history.

**Denormalized `train_run_id`/`class` on `seat_allocations`.** This lets lazy expiry and
availability queries scan one run and class through `seat_allocations_active_idx` without joining
`run_seats`. Both values are immutable after insert, so the denormalization can't drift.

**`payment_intents_one_success_per_booking`.** A partial unique index that makes "charged twice for
one booking" impossible to commit. A second successful charge (from a user double-paying via two
intents) is detected during processing and routed to an automatic refund.

**`bookings.version`.** Incremented on every transition. Returned as `ETag` so clients can detect
stale views. It is not used for locking (we use `FOR UPDATE`).

## Availability query (read path)

```sql
SELECT count(*) AS free
FROM run_seats s
WHERE s.train_run_id = $run AND s.class = $class
  AND NOT EXISTS (
    SELECT 1 FROM seat_allocations a
    WHERE a.run_seat_id = s.id
      AND a.status IN ('HELD','CONFIRMED')
      AND NOT (a.status = 'HELD' AND a.expires_at <= now())   -- expired holds count as free
      AND a.segment && int4range($from, $to));
```

Search results may be cached in Redis for a few seconds, keyed by
`(run, class, from, to)` and invalidated on allocation changes. They are labelled "approximate". The
hold call is always authoritative.

## Migrations

- Kysely `Migrator`, TypeScript files under `apps/api/src/migrations/`, named
  `YYYYMMDDHHMM_<module>_<what>.ts`. SQL is written with `sql\`…\`` so constraints are explicit.
- **Forward-only and immutable once committed.** Fix mistakes with a new migration. A Claude Code
  hook blocks edits to committed migration files.
- Each migration is one transaction. Concurrent index builds (`CREATE INDEX CONCURRENTLY`) go in
  their own non-transactional migration.
- Destructive changes use expand → migrate → contract across separate releases.

## Retention

- `idempotency_keys`: purge after 24h (worker job).
- `outbox_events`: purge published rows after 7 days.
- `payment_webhook_inbox`: keep 90 days (dispute evidence).
- Bookings, allocations, events, payments, refunds: never purged by the app.
