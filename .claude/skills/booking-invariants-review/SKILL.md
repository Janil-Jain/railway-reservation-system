---
name: booking-invariants-review
description: Use before declaring done on ANY change that touches seat inventory, holds, bookings, payments, refunds, cancellation, idempotency, the outbox, or background sweepers/reconcilers in this railway reservation project. Checks the change against invariants I1–I10, lock ordering and the required race tests.
---

# Booking invariants review

Read `docs/architecture/booking-invariants.md` first. Then go through the diff (`git diff main...HEAD`
plus uncommitted changes) and answer **every** question below with evidence: a file:line, a test
name, or "N/A because …". Report any "no" as a blocking finding and fix it before claiming done.

## Allocation and holds

1. Does every new path that creates `HELD`/`CONFIRMED` allocations go through `inventory`'s public
   API, inside the caller's transaction?
2. Is the `(run, class)` advisory lock taken **before** any row locks? Do other locks follow the
   order: advisory → booking → allocations → payment intent → refunds, with rows locked in sorted id order?
3. Is the `seat_allocations_no_overlap` exclusion constraint untouched, and is `23P01` mapped to
   `SeatsUnavailable` (not a 500)?
4. Can a partial hold (fewer seats than passengers) ever commit?
5. Do all expiry decisions compare against Postgres `now()`, never `Date.now()`?

## State transitions

6. Is each status change a conditional `UPDATE … WHERE status = <expected>` whose row count is
   checked, driven by the pure transition table?
7. Is a `booking_events` row and an outbox event written **in the same transaction**?

## Payments and refunds

8. Is any external call (provider, email) made while a DB transaction is open? (It must not be.)
9. Do provider calls carry a stable idempotency key derived from our row id?
10. Is webhook processing deduplicated via `payment_webhook_inbox` and safe against out-of-order events?
11. Is the late-payment path (paid after expiry/abandon) handled: re-allocate or refund, never keep the money?
12. Is Σ refunds ≤ captured enforced under the payment-intent row lock?

## Idempotency and recovery

13. Does every new mutating endpoint require `Idempotency-Key`, completing it in the same tx as the effect?
14. Are new background jobs DB-state-driven (`FOR UPDATE SKIP LOCKED`), idempotent, and safe if Redis
    is wiped or two workers run them at once?
15. Is there a row in the failure-recovery matrix (§9) for every new crash point? If not, add it.

## Tests

16. For each scenario in §10 affected by the change, is there a test against **real Postgres** that
    asserts the **final DB state**? Name it.
17. Does `pnpm check` pass? Paste the summary.

Output: a table `# | verdict (ok / finding / N/A) | evidence`, followed by the blocking findings.
