# Development roadmap

Each milestone ends with `pnpm check` green, the listed tests present, and docs updated. Work one
milestone at a time and one step per PR. Status: ✅ done · 🔜 next · ⬜ planned.

## ✅ M0 — Foundation

pnpm workspace (api, web, shared), strict TS, ESLint + Prettier, module-boundary checker, local
Postgres/Redis scripts + docker-compose, config validation, health endpoints, throwaway-DB test
harness, architecture docs, invariants, schema draft, CLAUDE.md + Claude Code config.

## 🔜 M1 — Platform core

- Kysely `Migrator` + `pnpm db:migrate` / `db:migrate:test`; test helper migrates each test DB
  (template database for speed).
- `CamelCasePlugin`; `Database` interface per module.
- `withTransaction(db, fn)` helper; `Tx` passing convention.
- `AppError` hierarchy + problem+json error handler; Postgres error translation helpers.
- zod type provider, `@fastify/helmet`, `@fastify/sensible`, request-id propagation.
- Idempotency: `idempotency_keys` migration + Fastify preHandler / `completeIdempotent(tx, …)`.
- Outbox: `outbox_events` migration + `emit(tx, event)`; relay job (BullMQ repeatable) in worker.
- Worker bootstrap: BullMQ connection, job registry, graceful shutdown.
- **Exit tests:** idempotency replay / reuse-with-different-body / concurrent same-key;
  outbox emitted only on commit; error mapping.

## ⬜ M2 — Identity

- `users`, `user_sessions`; register, login, logout, `me`. Password hashing with `@node-rs/argon2`.
- Opaque session token in an httpOnly, Secure, SameSite=Lax cookie; hashed at rest.
- `requireUser` / `requireAdmin` preHandlers. Login rate limit (Redis).
- **Exit tests:** auth flows, session revocation, role checks.

## ⬜ M3 — Catalog and search

- Stations, trains, stops, coach layouts, fare rules, train runs (admin endpoints + seed script).
- Run generation for a date range from `runs_on`; `run_seats` materialization (via inventory's
  public API).
- `GET /v1/search?from=&to=&date=` returns runs serving both stations in order, with times, classes
  and fares. Fare = pure function (unit-tested).
- **Exit tests:** search correctness across multi-day trains and timezones; fare calculation.

## ⬜ M4 — Inventory (concurrency core)

- `run_seats`, `seat_allocations` migrations with the exclusion constraint.
- `holdSeats(tx, …)`, `confirmAllocations(tx, …)`, `releaseAllocations(tx, …)`,
  `availability(…)`. Advisory lock + lazy expiry as in booking-invariants.md §4.
- Seat-selection strategy (berth preference, keep group in one coach) as a pure function.
- **Exit tests (mandatory):** the last-K-seats race; segment overlap matrix; constraint backstop;
  lazy release of expired holds; lock-timeout behaviour.

## ⬜ M5 — Booking

- `bookings`, `booking_passengers`, `booking_events` migrations.
- `POST /v1/bookings` (idempotent): resolve journey → hold → booking `HELD` with PNR → outbox.
- `GET /v1/bookings/:pnr`, `GET /v1/me/bookings`, `POST /v1/bookings/:id/abandon`.
- State machine as a pure transition table; `booking_events` audit on every transition.
- Hold-expiry sweeper (`FOR UPDATE SKIP LOCKED`).
- **Exit tests:** state machine table test; sweeper idempotency and concurrency; abandon releases
  seats.

## ⬜ M6 — Payments and reconciliation

- `PaymentProvider` port + `FakePaymentProvider` (configurable success/failure/delay/lost-webhook).
- Intents, provider call outside tx, signed webhook endpoint → inbox → worker processor.
- Confirm flow; reconciler; late-payment path (re-allocate or refund); amount-mismatch review flag.
- **Exit tests:** duplicate/out-of-order webhooks; lost webhook recovered by reconciler;
  payment-vs-sweeper race at the expiry boundary; double charge → auto refund.

## ⬜ M7 — Cancellation and refunds

- Cancellation policy (pure, table-driven tests).
- `POST /v1/bookings/:id/cancellations` (per-passenger, idempotent); seats released immediately.
- Refund executor with retry/backoff, `FAILED` alerting; refund status in booking view.
- **Exit tests:** Σ refunds ≤ captured under concurrent partial cancellations; cancel after
  departure rejected; executor retry idempotency.

## ⬜ M8 — Web application

- Search → results → class/fare → passenger form → hold with live countdown → pay (fake provider
  page) → confirmation/PNR → my bookings → cancel.
- TanStack Query for server state; zod contracts from `@railway/shared`; idempotency keys generated
  per user action (stable across retries of that action).
- Playwright E2E for the happy path and the hold-expired path.

## ⬜ M9 — Operations and hardening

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
