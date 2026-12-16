# ADR-0003: Kysely (typed SQL builder) instead of an ORM

**Status:** Accepted (2026-12-16)

**Context.** The critical paths need `FOR UPDATE`, `SKIP LOCKED`, advisory locks, range types,
exclusion-constraint errors and explicit transaction passing. Prisma hides SQL and makes row locks
awkward. Drizzle is viable, but its transaction and raw-SQL ergonomics are less explicit.

**Decision.** Kysely with the `pg` driver. Migrations through Kysely's `Migrator`, written mostly
as raw `sql` so DDL is explicit.

**Consequences.** We write SQL deliberately and can see every query's locking behaviour. We maintain
TS table interfaces by hand (or later generate them with `kysely-codegen`).
