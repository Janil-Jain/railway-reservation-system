# Railway Ticket Reservation System

Modular monolith: React + TypeScript web, Fastify API + worker, PostgreSQL (source of truth), Redis
(cache/queues only). Correctness of seat allocation and money handling matters more than anything
else in this repo.

## Read before changing things

- `docs/architecture/booking-invariants.md`: **invariants I1–I10, lock ordering, state machines,
  failure recovery.** Mandatory before touching `inventory`, `booking` or `payments`.
- `docs/architecture/overview.md`: module map and dependency rules.
- `docs/architecture/database.md` + `schema-draft.sql`: table ownership and the target schema.
- `docs/conventions.md`: code style, error model, testing standards.
- `docs/roadmap.md`: current milestone. Work only on the current milestone unless asked.

## Commands

```bash
pnpm services:up        # start local Postgres 16 + Redis 7 (no Docker); services:status / services:down
pnpm db:migrate         # apply migrations to DATABASE_URL (apps/api/.env)
pnpm db:seed            # idempotent demo catalog: 8 stations, 2 trains, 60 days of runs
pnpm --filter @railway/api dev          # API on :3000 (reads apps/api/.env)
pnpm --filter @railway/api dev:worker   # worker: outbox relay, event handlers, periodic tasks
pnpm --filter @railway/web dev          # web on :5173, proxies /api → :3000
pnpm check              # format:check + lint + module boundaries + typecheck + all tests — run before every commit
pnpm --filter @railway/api test -- test/some.test.ts   # one file
pnpm format             # prettier --write
pnpm e2e                # Playwright journeys on an isolated stack (own DB railway_e2e, ports 3100/5174)
```

Integration tests need the services running. A migrated template DB is built once per run
(`test/global-setup.ts`); each test file clones it with `createTestDb()` / `createTestApp()`.

## Layout

- `apps/api/src/{main,worker,app}.ts`: composition roots (the only place modules are wired).
- `apps/api/src/platform/`: infrastructure (config, db, redis, errors, idempotency, outbox).
  Never imports modules.
- `apps/api/src/modules/<name>/`: `index.ts` (public), `routes.ts`, `service.ts`,
  `repository.ts`, `domain/` (pure), `errors.ts`.
- `apps/api/src/migrations/`: forward-only; **never edit a committed migration** (a hook blocks it).
- `apps/api/test/`: integration + concurrency tests; `test/helpers/test-db.ts`.
- `packages/shared/`: zod contracts and value types shared by api and web.
- `apps/web/src/`: `features/<area>/` (pages, queries), `lib/` (api client, formatting,
  `useActionKey`), `ui/`, `styles/app.css` (tokens). `apps/web/e2e/`: Playwright journeys.

## Platform building blocks (use these, don't reinvent them)

- `withTransaction(db, fn)`: `platform/tx.ts`. Outermost use case only; pass `tx` down.
- `sendIdempotent(db, req, reply, owner, (tx) => …)`: every mutating route.
  `platform/http/idempotent-route.ts`.
- `emitEvent(tx, event)`: inside the state-changing tx. Consumers implement `EventHandler`
  (`platform/events.ts`) and are wired in `worker.ts`; `consumeOnce` is applied for you.
- `PeriodicTask` (`platform/periodic.ts`): sweepers/reconcilers; register in `worker.ts`.
- Errors: throw `AppError` subclasses (`platform/errors.ts`); map constraints with
  `translatePgError(err, { constraint_name: () => new DomainError() })`.
- New tables: add a migration to `src/migrations/` **and** to `src/migrations/index.ts`.
- jsonb parameters: always `jsonb(value)` from `platform/db.ts`.
- Auth: guard routes with `preHandler: requireUser` / `requireAdmin` and read `currentUser(req)`
  (from `modules/identity/index.ts`). Rate limits: `createRateLimiter` (`platform/rate-limit.ts`).
- Test fixtures: `test/helpers/auth.ts` (`signUp`, admin option),
  `test/helpers/catalog-fixtures.ts` (`seedOvernightTrain`, `scheduleRuns`),
  `test/helpers/inventory-fixtures.ts` (`tinyRun`, `stubBooking`),
  `test/helpers/booking-fixtures.ts` (`bookingRequest`, `createHeldBooking`).
- Booking transitions: always `applyCommand(tx, lockedBooking, command, actor)` (booking module).
  Booking reaches payments only through injected ports (`RefundRequester`, `RefundsLookup`).
- Money: `settlePayment` is the only way a payment result touches a booking; refunds only via
  `createRefund(tx, …)` (enforces I5). Tests assert `moneyKeptWithoutBooking(db)` is empty (I4)
  (`test/helpers/payment-fixtures.ts`: `confirmedBooking`, `deliver`, `expireHold`; the test app
  exposes its in-memory `provider`).
- Module tables: declare them in the module's `schema.ts` via `declare module '../../platform/db.js'`.

## Hard rules

1. Import other modules **only through their `index.ts`**. Query **only your module's tables**.
   `pnpm lint` enforces the import rule.
2. Seat availability, holds, bookings and payments live in **Postgres only**. Never use Redis as a
   lock or source of truth for them.
3. Every seat-allocation path goes through `inventory` and keeps the `seat_allocations_no_overlap`
   exclusion constraint. Never drop or weaken it.
4. Follow the lock order: advisory alloc lock → booking → allocations → payment intent → refunds.
5. Never call external services (payment provider, email) inside a DB transaction.
6. Expiry and time comparisons use Postgres `now()`. Domain functions take `now` as an argument.
7. State changes go through the module's transition function and a conditional
   `UPDATE … WHERE status = <expected>`. Write a `booking_events` row and an outbox event in the
   same tx.
8. Business mutations (bookings, payments, cancellations, admin changes) require
   `Idempotency-Key`; complete the key in the same transaction as the effect. Auth endpoints
   (register/login/logout) are exempt: they are naturally idempotent or create no shared state.
9. Money is integer minor units (`Money` from `@railway/shared`). No floats, no `numeric` strings
   in arithmetic.
10. Don't mock Postgres in tests for anything involving transactions, locks or constraints.

## Workflow

1. **Design first** for any new feature or module: `superpowers:brainstorming`, then
   `superpowers:writing-plans` (save plans in `docs/plans/`).
2. **TDD:** `superpowers:test-driven-development`. Failing test, then code, then refactor. For
   inventory/booking/payments, write the concurrency test from booking-invariants.md §10 first.
3. Changes touching inventory/booking/payments: run the project skill
   **`booking-invariants-review`** before declaring done.
4. New module: follow the project skill **`new-module`**. New migration: follow **`db-migration`**.
5. Before claiming done: `superpowers:verification-before-completion`, then run `pnpm check` and
   show the output.
6. Before a PR: `/code-review` (or `pr-review-toolkit:review-pr`); `pr-review-toolkit:silent-failure-hunter`
   for error-handling-heavy changes.
7. Bugs: `superpowers:systematic-debugging`. Reproduce with a failing test first.
8. Library APIs (Fastify 5, Kysely, BullMQ, zod 4, React 19): check current docs (context7 MCP if
   connected) instead of relying on memory. Several of these had breaking majors recently.

## Conventions (summary; details in docs/conventions.md)

- ESM; relative imports end in `.js`; `import type` for types; no `any`.
- Files kebab-case; DB snake_case; API `/v1/<plural>`; events `PastTense`.
- Errors: extend `AppError` with a stable `code`; the API returns problem+json.
- Conventional Commits: `feat(inventory): …`. Branches `feat/<module>-<thing>`.
- TypeScript is pinned to 6.0.x for typescript-eslint compatibility (ADR-0004). Don't bump it to 7.
