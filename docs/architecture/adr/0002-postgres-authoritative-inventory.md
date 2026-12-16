# ADR-0002: PostgreSQL is authoritative for seat inventory; Redis is not

**Status:** Accepted (2026-12-16)

**Context.** Overselling a seat is the worst failure in the domain. Common approaches: Redis
locks/counters, `SERIALIZABLE` transactions, row-per-segment locking, range exclusion constraints.

**Decision.** Store allocations as `int4range` segments with a partial `gist` exclusion constraint
(no overlapping active allocations per seat). Serialize allocators per `(run, class)` with
`pg_advisory_xact_lock` to avoid contention storms. Holds expire by DB time (`now()`), lazily on
allocation and through a DB-driven sweeper. Redis is used only for caching, rate limiting and job
scheduling.

**Consequences.** Overselling is impossible as long as the constraint exists, regardless of
application bugs. Allocation throughput per (run, class) is bounded by one short transaction at a
time (milliseconds), which is acceptable. Losing Redis loses no booking state.
