# Development roadmap

Each milestone ends with `pnpm check` green, the listed tests present, and docs updated. Work one
milestone at a time and one step per PR. Status: ✅ done · 🔜 next · ⬜ planned.

## ✅ M0 — Foundation

pnpm workspace (api, web, shared), strict TS, ESLint + Prettier, module-boundary checker, local
Postgres/Redis scripts + docker-compose, config validation, health endpoints, throwaway-DB test
harness, architecture docs, invariants, schema draft, CLAUDE.md + Claude Code config.

## ✅ M1 — Platform core

- Kysely `Migrator` with a static migration list (`src/migrations/index.ts`), `pnpm db:migrate`;
  tests clone a migrated template database per file (`test/global-setup.ts`).
- `CamelCasePlugin`; `Database` interface extended by modules via declaration merging.
- `withTransaction(db, fn)` (translates Postgres race errors to `ConcurrencyConflictError`).
- `AppError` hierarchy, problem+json handler (validation, 404, Fastify client errors, 500 hiding),
  `translatePgError` with constraint → domain-error mapping.
- zod type provider, helmet, safe request-id propagation (`x-request-id`).
- Idempotency: `idempotency_keys` (with claim tokens), `executeIdempotent`, `sendIdempotent`
  route helper, hourly purge.
- Outbox: `outbox_events`, `emitEvent(tx, …)`, `relayOutboxBatch` (SKIP LOCKED), BullMQ
  `domain-events` delivery, `consumed_events` + `consumeOnce` for exactly-once effects.
- Worker runtime: in-process DB-driven periodic tasks (not Redis-dependent) + BullMQ event worker,
  graceful shutdown.
- **Tests (38 in api):** replay, reuse with a different body, canonical hashing, concurrent
  duplicates, stale-claim takeover, takeover-vs-stalled-attempt race; outbox commit/rollback,
  at-least-once, concurrent relays without duplicates; consumeOnce under concurrency; worker
  end-to-end; outbox requeue after Redis loss; error mapping incl. real lock timeout.

## ✅ M2 — Identity

- `users`, `user_sessions` migration; `identity` module (`routes`, `service`, `repository`,
  `credentials`, `schema`), shared zod contracts in `@railway/shared`.
- `POST /v1/auth/register` (auto sign-in), `POST /v1/auth/login`, `POST /v1/auth/logout`,
  `GET /v1/me`.
- argon2id password hashing (hashing happens outside DB transactions); constant-work verify for
  unknown emails; one error code for wrong password and unknown email.
- 256-bit opaque session token in an httpOnly, SameSite=Lax cookie (Secure in production); only
  its sha256 is stored; expiry by DB clock; logout revokes.
- Root-level session hook + `requireUser` / `requireAdmin` / `currentUser` for other modules.
- Redis fixed-window limits on failed logins: per (email, IP) and per IP; fails open on Redis outage.
- `TRUST_PROXY`, `SESSION_TTL_HOURS` config; hourly session purge task; `user:promote-admin` command line.
- **Tests (13):** register/login/logout/me, case-insensitive duplicate email, validation, identical
  401s, hashed-token storage, expiry, revocation, admin guard, rate limit + no cross-client lockout.

## ✅ M3 — Catalog and search

- Catalog tables (stations, trains, minute-offset stops, coach layouts, fare rules, train runs)
  and inventory's `run_seats`, in one migration.
- Admin (idempotent, `requireAdmin`): `POST /v1/admin/stations`, `POST /v1/admin/trains` (whole
  definition, atomic; all cross-field issues reported at once), `POST /v1/admin/trains/:number/runs`.
- Run scheduling: operating weekdays only; departure = origin's local date and time in its time zone;
  booking opens 120 days before; `ON CONFLICT DO NOTHING` makes repeats/concurrency safe.
- Seats materialized per run inside the scheduling transaction through an injected
  `RunSeatProvisioner` port (catalog never imports inventory); a single set-based INSERT.
- `GET /v1/search?from&to&date` (date = boarding station's local date), `GET /v1/stations?q`;
  `resolveJourney()` for booking (segment, boarding time, fare, bookable).
- Pure domain: `validateTrainDefinition`, `serviceDates`, `fareMinor`; shared `standardBerths`.
- `pnpm db:seed`: idempotent demo catalog (2 trains, 8 stations, 60 days of runs).
- **Tests:** 22 domain unit tests; 17 integration tests incl. concurrent scheduling (no duplicate
  runs/seats), after-midnight boarding dates, direction, booking window, journey resolution.

## ✅ M4 — Inventory (concurrency core)

- `seat_allocations` with the `seat_allocations_no_overlap` exclusion constraint (FKs to bookings
  arrive with the booking migration in M5).
- `holdSeats(tx, …)`: advisory lock per (run, class) → id-ordered lazy release of expired holds →
  free-seat query → pure `selectSeats` (one coach, tightest seat window, berth preferences) →
  insert; `23P01` mapped to `SeatsUnavailable` (409, with `available`). All or nothing.
- `confirmAllocations` (all-or-nothing, idempotent, decided by allocation state not the clock),
  `releaseAllocations` (per passenger, seats sellable immediately), `availableSeats` (one query
  for many runs/segments; expired holds count as free).
- Search results now include live `available` per class through an injected
  `AvailabilityProvider` port.
- Pool `error` handler: an idle connection dying no longer crashes the process.
- **Tests (17 inventory + 7 selection):** last-K race (40 vs 5 seats), group holds never partial,
  segment matrix, availability per segment, constraint backstop (direct insert and a
  lock-bypassing concurrent writer), lazy expiry, confirm all-or-nothing / after release / past
  expiry, confirm-vs-lazy-release race, multi-passenger release-vs-confirm consistency, release,
  fail-fast lock timeout. Every critical line was mutation-tested.

## ✅ M5 — Booking

- `bookings` (PNR, journey/fare snapshots, version), `booking_passengers`, `booking_events`;
  allocations now reference real bookings and passengers (FKs).
- `POST /v1/bookings` (idempotent): resolve journey → booking window check → HELD booking with a
  CSPRNG PNR (collision-safe via `ON CONFLICT DO NOTHING`) → passengers → `holdSeats` → audit row →
  `BookingHeld` outbox event, all in one transaction. Booking and seat holds share one expiry instant.
- `GET /v1/bookings/:pnr` (owner or admin; others get 404), `GET /v1/me/bookings`,
  `POST /v1/bookings/:id/abandon` (idempotent; seats freed at once). ETag = booking version.
- Pure, exhaustive state machine (`nextStatus`) + `applyCommand` (conditional UPDATE + event +
  outbox) used by every transition, including M6/M7 ones already in the table.
- Hold-expiry sweeper: one booking per transaction, `SKIP LOCKED`; DB CHECK makes a hold expiry
  exist if and only if the booking is HELD.
- **Tests:** 12 unit (state machine, PNR); 22 integration incl. HTTP race for the last K seats,
  rollback + key release on `SEATS_UNAVAILABLE`, ownership, concurrent sweepers, sweeper vs
  abandon, sweepers vs new bookings releasing the same holds.

## ✅ M6 — Payments and reconciliation

- `payment_intents` (one open and one _applied_ payment per booking, enforced by partial unique
  indexes), `payment_webhook_inbox`, `refunds`.
- `PaymentProvider` port; `FakePaymentProvider` (HMAC-signed webhooks; memory store for tests,
  Redis store so the API and worker share it in development; scriptable failures).
- Two-phase initiation (`POST /v1/bookings/:id/payments`): intent committed with the idempotency
  key, provider called after commit; retries resume. Dev-only `/v1/dev/fake-checkout/:intentId`.
- Raw-body signed webhook endpoint → deduplicated inbox → worker processing.
- Settlement: confirm (I2), late payment re-allocation (advisory lock before booking) or full
  refund, duplicate-payment refund, amount-mismatch review flag; failures never override success.
- Reconciler (lost webhooks, never-submitted intents, crash mid-settlement) and refund executor
  (lease/backoff, provider idempotency by refund id, permanent failure → `RefundFailed`). The
  executor moved here from M7 because M6 already creates refunds (I4).
- **Tests (20):** every money path, with an I4 query (`moneyKeptWithoutBooking`) asserted after
  each scenario; races: success vs hold sweeper, concurrent settlement, many late payments for few
  seats, concurrent partial refunds (I5). Settlement guards mutation-tested.

## ✅ M7 — Cancellation and refunds

- Pure cancellation policy (flat / 25 % / 50 % / none by hours to departure; rounding up; never
  below the flat charge or above the fare) with boundary-table tests.
- `POST /v1/bookings/:id/cancellations` (per passenger, idempotent): seats released at once,
  per-passenger `refund_minor`, `PARTIALLY_CANCELLED` / `CANCELLED`, one refund for the total via
  the `RefundRequester` port (I5 enforced in payments).
- Booking view now shows per-passenger refunds and the booking's refunds with their status
  (`RefundsLookup` port).
- **Tests:** 12 policy unit tests; 10 integration tests incl. time-based amounts, < 4 h,
  departed, ownership, unknown/already-cancelled passengers, concurrent cancellations (different
  passengers / same passenger), resale of a cancelled seat; I4 asserted after each. Mutation-tested.

## ✅ M8 — Web application

- React 19 + React Router 8 + TanStack Query; zod contracts from `@railway/shared` validate every
  response. Self-hosted fonts (Barlow Condensed for signage, Atkinson Hyperlegible for text).
- Search (station-board inputs, timetable with live seats per class) → passenger form → hold with
  a server-clock countdown (skew learned from the `Date` header) → test gateway → confirmation
  (polls until the worker settles) → my bookings → per-passenger cancellation with refunds shown.
- One `Idempotency-Key` per user action, kept across retryable failures, dropped on definite
  answers; queries retry only retryable errors. Plain-language messages for every error code.
- Lapsed holds keep re-checking until the sweeper releases them (bug found by E2E, fixed).
- **Tests:** 7 unit (formatting, error parsing, clock skew); Playwright E2E (`pnpm e2e`) on an
  isolated stack (own DB, API :3100, worker, Vite :5174): full journey with cancellation,
  declined-then-retried payment, hold expiry.

## 🔜 M9 — Operations and hardening

- Notifications module (email via outbox → provider; fake in dev).
- Admin: train-run cancellation (bulk cancel + full refunds), manual review queue, failed refunds.
- Observability: metrics (holds created/expired, allocation lock wait, reconciler lag, refund
  failures), structured alerts.
- Rate limiting on search and hold endpoints (Redis).
- Load test of allocation for a hot run (k6 or autocannon); chaos test that kills the worker
  mid-flow and verifies recovery.
- CI pipeline (GitHub Actions with Postgres + Redis service containers).

## ⬜ Later

Waitlist / RAC with automatic promotion on cancellation; quotas (Tatkal, ladies, senior);
chart preparation; seat maps in the UI; multiple payment providers.
