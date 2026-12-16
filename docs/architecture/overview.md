# Architecture overview

## Shape: a modular monolith

One repository, one deployable backend, **two process roles** built from the same code:

| Process  | Entry                    | Responsibility                                                                        |
| -------- | ------------------------ | ------------------------------------------------------------------------------------- |
| `api`    | `apps/api/src/main.ts`   | HTTP (Fastify). Short transactions only. Never waits on slow I/O while holding locks. |
| `worker` | `apps/api/src/worker.ts` | Hold-expiry sweeper, payment reconciler, refund executor, outbox relay.               |
| `web`    | `apps/web`               | React SPA. Talks only to the API over `/api`.                                         |

Why not microservices: seat allocation, booking and payment confirmation must be **atomic across
modules**. Inside one process they share one Postgres transaction. Across services they would need
sagas and distributed locks, which this project doesn't need yet. Module boundaries are enforced in
code, so a module can be extracted later if there is a real reason (see ADR-0001).

## Stack

| Concern       | Choice                                       | Why                                                                                          |
| ------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Runtime       | Node 22 LTS, ESM, pnpm workspaces            | Matches the environment; pnpm is strict about phantom dependencies.                          |
| Language      | TypeScript 6.0 (strict)                      | 7.0 exists but `typescript-eslint` supports <6.1 (ADR-0004).                                 |
| HTTP          | Fastify 5 + `fastify-type-provider-zod`      | Fast, schema-first, first-class `inject()` for tests.                                        |
| Validation    | zod 4, shared via `@railway/shared`          | One schema validates the request at runtime and generates the TS type.                       |
| SQL           | Kysely + `pg`                                | Typed SQL with full control: `FOR UPDATE`, advisory locks, exclusion constraints (ADR-0003). |
| Database      | PostgreSQL 16 (`btree_gist`, `pgcrypto`)     | **Single source of truth** for inventory, bookings, money (ADR-0002).                        |
| Cache / queue | Redis 7 + BullMQ                             | Caching, rate limits, job scheduling. Never authoritative.                                   |
| Frontend      | React 19, Vite, React Router, TanStack Query | Server-state-centric UI; the server decides availability, never the client.                  |
| Tests         | Vitest; real Postgres and Redis              | Locking and isolation can't be mocked meaningfully.                                          |

## Repository layout

```
apps/
  api/
    src/
      main.ts, worker.ts, app.ts      # composition roots: the only place modules are wired together
      platform/                       # infrastructure: config, db, redis, errors, idempotency, outbox, jobs
      modules/
        identity/   catalog/   inventory/   booking/   payments/   notifications/
          index.ts                    # PUBLIC API of the module: the only file others may import
          routes.ts                   # HTTP adapter (thin)
          service.ts                  # use cases; owns transactions
          repository.ts               # SQL for this module's tables only
          domain/                     # pure logic: state machines, policies (no I/O)
          *.test.ts                   # unit tests beside the code
      migrations/                     # forward-only, timestamped, never edited once committed
    test/                             # integration and concurrency tests, helpers
  web/
    src/ (features/<feature>/, shared/ui, api client)
packages/
  shared/                             # zod contracts and value types used by api + web
docs/                                 # architecture, ADRs, conventions, roadmap
infra/                                # docker-compose for local services
scripts/                              # dev-services.sh, boundary checker
```

## Module map

```
identity ◄──────────── booking ──────► inventory ◄┄┄ catalog (ports: seats, availability)
                          ▲               ▲
                          │ settlement    │
                       payments ──────────┘ (via booking)     notifications ◄── (outbox events)
```

| Module          | Owns tables                                                                      | Responsibility                                              |
| --------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `identity`      | `users`, `user_sessions`                                                         | Accounts, auth, roles.                                      |
| `catalog`       | `stations`, `trains`, `train_stops`, `coach_layouts`, `fare_rules`, `train_runs` | What runs, where, when, at what price. Search.              |
| `inventory`     | `run_seats`, `seat_allocations`                                                  | Seat availability, holds, allocation. **Concurrency core.** |
| `booking`       | `bookings`, `booking_passengers`, `booking_events`                               | Booking lifecycle, PNR, cancellation orchestration.         |
| `payments`      | `payment_intents`, `payment_webhook_inbox`, `refunds`                            | Provider integration, webhooks, reconciliation, refunds.    |
| `notifications` | `notifications`                                                                  | Email/SMS from domain events.                               |
| `platform`      | `idempotency_keys`, `outbox_events`, `kysely_migration`                          | Cross-cutting infrastructure.                               |

## Dependency rules (enforced by `scripts/check-module-boundaries.mjs`)

1. A module imports another module **only via its `index.ts`**. No reaching into `repository.ts`.
2. A module reads and writes **only its own tables**. Cross-module data goes through the owner's
   public functions. Foreign keys across modules are allowed; queries across them are not.
3. `platform/` never imports from `modules/`.
4. No dependency cycles between modules. Where a module must trigger another that depends on it
   (catalog scheduling runs → inventory creating seats), it declares a **port** (a function type,
   e.g. `RunSeatProvisioner`) and `app.ts` injects the implementation. Reverse-direction notification (e.g. payments → booking
   "payment succeeded") goes through **outbox events**, or through a callback port that the
   composition root injects.
5. Cross-module operations that must be atomic pass a transaction handle (`Tx`) explicitly. The
   **calling use-case owns the transaction**. Callees never `BEGIN`/`COMMIT`.
6. Modules never call external services (payment provider, email) inside a DB transaction.

## Request flow (happy path booking)

```
POST /v1/bookings  (Idempotency-Key)
  └─ booking.service.createBooking  ── BEGIN ──────────────────────────────────────────────┐
       ├─ idempotency: claim key                                                          │
       ├─ catalog.resolveJourney(trainRun, from, to, class)   (read-only)                 │
       ├─ inventory.holdSeats(tx, run, class, segment, n, ttl)  → seat_allocations HELD   │
       ├─ insert bookings(HELD) + booking_passengers                                      │
       ├─ outbox: BookingHeld                                                             │
       └─ idempotency: store response ─────────────────────────────── COMMIT ─────────────┘
POST /v1/bookings/:id/payments → payments creates intent (commit) → calls provider (no tx)
Provider webhook / reconciler → payments marks SUCCEEDED → booking.confirm(tx) → inventory.confirm(tx)
```

Full rules for each step: [booking-invariants.md](./booking-invariants.md). Tables:
[database.md](./database.md).
