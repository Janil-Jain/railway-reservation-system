# ADR-0001: Modular monolith

**Status:** Accepted (2026-12-16)

**Context.** Holding seats, confirming payment and confirming seats must be atomic. The team is
small and the domain is still being discovered.

**Decision.** Build one Fastify backend (API and worker processes) with internal modules
(`identity`, `catalog`, `inventory`, `booking`, `payments`, `notifications`) that share one
PostgreSQL database. A module exposes only `index.ts` and touches only its own tables. Boundaries are
checked by `scripts/check-module-boundaries.mjs` in `pnpm lint`.

**Consequences.** Cross-module atomicity comes from ordinary DB transactions. We can't scale
modules independently, and that isn't needed yet. Extraction later is possible because modules
already communicate through public APIs and outbox events.
