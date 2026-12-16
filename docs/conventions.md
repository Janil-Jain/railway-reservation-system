# Coding conventions and testing standards

## TypeScript

- Strict mode with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. No `any`; use
  `unknown` + zod at boundaries.
- ESM everywhere; relative imports end in `.js` (NodeNext resolution).
- `import type` for type-only imports (lint-enforced).
- Prefer plain functions and object literals over classes. Classes only for errors and adapters
  with state (e.g. a provider client).
- Domain states are string-literal unions with exhaustive `switch` (lint-enforced via
  `switch-exhaustiveness-check`).
- Branded IDs for cross-module identifiers once modules exist:
  `type BookingId = string & { readonly __brand: 'BookingId' }`.
- No floating-point money. Use `Money` from `@railway/shared`.
- No `Date.now()` in business decisions that compare against DB timestamps (invariant I9). Pure
  domain functions take `now` as a parameter.

## Naming

| Thing             | Convention                         | Example                          |
| ----------------- | ---------------------------------- | -------------------------------- |
| Files             | kebab-case                         | `cancellation-policy.ts`         |
| Types, interfaces | PascalCase                         | `BookingStatus`                  |
| Functions, vars   | camelCase, verbs for functions     | `holdSeats`, `releaseExpired`    |
| DB tables/columns | snake_case, plural tables          | `seat_allocations.expires_at`    |
| Env vars          | SCREAMING_SNAKE                    | `SEAT_HOLD_TTL_SECONDS`          |
| Domain events     | PastTense, PascalCase              | `BookingConfirmed`               |
| API paths         | `/v1/<plural-noun>` + sub-resource | `POST /v1/bookings/:id/payments` |

Kysely maps snake_case ↔ camelCase via `CamelCasePlugin` (wired in milestone M1).

## Module internals

```
modules/<name>/
  index.ts          public API: exported functions + types only. Keep it small.
  routes.ts         Fastify plugin: parse with zod, call service, map result. No SQL, no business rules.
  service.ts        use cases; opens/receives transactions; orchestrates repository + domain + other modules.
  repository.ts     SQL for this module's tables; every function takes `db: Db | Tx` as its first arg.
  domain/*.ts       pure logic (state transitions, pricing, policies). No I/O, no imports from platform.
  errors.ts         typed domain errors (extend AppError with a stable `code`).
```

## Errors and API responses

- Domain errors extend `AppError { code, httpStatus }`. A single Fastify error handler maps them to
  RFC 9457 `application/problem+json`: `{ type, title, status, code, detail, requestId }`.
- Stable machine codes: `SEATS_UNAVAILABLE`, `HOLD_EXPIRED`, `INVALID_STATE_TRANSITION`,
  `IDEMPOTENCY_KEY_REUSED`, `REQUEST_IN_PROGRESS`, …
- Unknown errors → 500 with a generic message. Details go to the log, never to the client.
- Postgres errors are translated in repositories (`23P01` → `SeatsUnavailable`,
  `23505` → domain-specific conflict, `55P03`/`40P01` → retryable `ConcurrencyConflict`).

## Logging

- Fastify's pino logger, JSON lines, one `requestId` per request (propagated to jobs via payload).
- Log state transitions at `info` with ids (bookingId, pnr, paymentIntentId). Never log passwords,
  tokens, full card or provider payload secrets, or passenger PII beyond ids.

## Testing standards

| Level           | Where                          | Uses                                              | What                                                        |
| --------------- | ------------------------------ | ------------------------------------------------- | ----------------------------------------------------------- |
| Unit            | `src/**/*.test.ts` beside code | nothing external                                  | domain/ logic: state machines, fare and cancellation policy |
| Integration     | `apps/api/test/**`             | real Postgres (throwaway DB per file), real Redis | repositories, services, routes via `app.inject()`           |
| Concurrency     | `apps/api/test/concurrency/**` | real Postgres, many pool connections              | races from booking-invariants.md §10                        |
| Contract        | `packages/shared`              | zod                                               | API schemas parse known-good and known-bad payloads         |
| E2E (later, M8) | `apps/web/e2e`                 | Playwright, full stack                            | search → hold → pay → confirm → cancel                      |

Rules:

1. **TDD for domain and invariant code.** Write the failing test first (`superpowers:test-driven-development`).
2. **Never mock Postgres** for anything touching locking, constraints or transactions. Mocks are
   for external providers (payment gateway, email) behind a port interface, with a fake
   implementation in `test/fakes/`.
3. Every bug fix starts with a regression test that reproduces it.
4. Tests are independent and order-agnostic: each file creates its own database via
   `test/helpers/test-db.ts`; no shared mutable fixtures.
5. Time-dependent tests control time through DB state (e.g. insert holds with past `expires_at`),
   not by sleeping.
6. Concurrency tests use separate connections (`Promise.all` over a pool of ≥ N), and assert on
   **final database state**, not just on return values.
7. Coverage is not a target. The §10 scenarios in booking-invariants.md are mandatory.

## Git

- Trunk-based: short-lived branches `feat/<module>-<thing>`, `fix/…`, `chore/…`; squash-merge.
- Conventional Commits: `feat(inventory): hold seats with segment exclusion constraint`.
- `pnpm check` must pass before every commit (format, lint, boundaries, typecheck, tests).
- One milestone step per PR. Migrations ship in the same PR as the code that uses them.
