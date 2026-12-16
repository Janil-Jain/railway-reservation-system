---
name: db-migration
description: Use when adding or changing database tables, columns, indexes or constraints in this railway reservation project.
---

# Writing a migration

1. **Never edit a committed migration** (a PreToolUse hook blocks it). Write a new one.
2. File: `apps/api/src/migrations/YYYYMMDDHHMM_<module>_<what>.ts` exporting `up(db)` (and
   `down(db)` only when it is truly reversible without data loss).
3. Write DDL with Kysely's `sql` template so constraints are explicit. Start from the module's
   section of `docs/architecture/schema-draft.sql`. If you diverge, update the draft and
   `database.md` in the same PR.
4. Required for every table: explicit PK, `NOT NULL` by default, `CHECK` for status sets, FK for
   every reference, `created_at timestamptz DEFAULT now()`, indexes for every FK used in lookups,
   and partial indexes for sweeper predicates.
5. Money is `bigint` minor units + `char(3)` currency. Time is `timestamptz`. Statuses are
   `text` + `CHECK`.
6. Large-table indexes: `CREATE INDEX CONCURRENTLY` in a separate migration with transactions
   disabled.
7. Breaking changes: expand → backfill → contract across separate migrations and releases.
8. Add or extend a test that proves the new constraint rejects bad data (insert a violating row,
   expect the SQLSTATE).
9. Update the module's table interfaces in the `Database` type. Run `pnpm check`.
