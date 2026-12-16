---
name: new-module
description: Use when creating a new backend module (e.g. identity, catalog, inventory, booking, payments, notifications) under apps/api/src/modules in this railway reservation project.
---

# Creating a backend module

1. Confirm the module, its owned tables and its public API against
   `docs/architecture/overview.md` and `docs/architecture/database.md`. If they differ, update the
   docs first (and add an ADR if it's a real decision change).
2. Create `apps/api/src/modules/<name>/` with:
   - `index.ts`: exports only the functions and types other modules and the composition root need.
   - `domain/`: pure logic first, with unit tests written **before** the implementation (TDD).
   - `errors.ts`: domain errors extending `AppError` with stable `code`s.
   - `repository.ts`: SQL for owned tables only; each function takes `db: Db | Tx` first.
   - `service.ts`: use cases; opens a transaction when it is the outermost caller, otherwise
     accepts `tx`.
   - `routes.ts`: a Fastify plugin with zod schemas from `@railway/shared`, no business logic.
3. Add migrations for owned tables (follow the `db-migration` skill) and extend the `Database`
   interface.
4. Register routes / jobs in `app.ts` / `worker.ts` only (composition roots).
5. Add integration tests in `apps/api/test/<name>/` using `createTestDb()`.
6. Run `pnpm check`. The boundary checker must pass.
7. Tick the milestone items in `docs/roadmap.md`.
