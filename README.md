# Railway Ticket Reservation System

Modular monolith (React + TypeScript, Fastify, PostgreSQL, Redis) with concurrency-safe,
segment-based seat allocation, temporary holds, idempotent payments with reconciliation, and
cancellation/refunds.

## Quick start

Requirements: Node 22, pnpm 10, and either Docker or local PostgreSQL 16 + Redis 7 binaries.

```bash
pnpm install
cp .env.example apps/api/.env
pnpm services:up                      # or: docker compose -f infra/docker-compose.yml up -d
pnpm check                            # format, lint, boundaries, typecheck, tests
pnpm --filter @railway/api dev        # http://localhost:3000/health/ready
pnpm db:seed                          # demo stations, trains and 60 days of runs
pnpm --filter @railway/api dev:worker # confirms payments, expires holds, pays refunds
pnpm --filter @railway/web dev        # http://localhost:5173
pnpm e2e                              # browser journeys on an isolated stack
```

## Documentation

- [Architecture overview](docs/architecture/overview.md)
- [Booking invariants, concurrency and recovery](docs/architecture/booking-invariants.md)
- [Database design](docs/architecture/database.md) · [schema draft](docs/architecture/schema-draft.sql)
- [Decision records](docs/architecture/adr/README.md)
- [Conventions and testing standards](docs/conventions.md)
- [Roadmap](docs/roadmap.md)
- [CLAUDE.md](CLAUDE.md): instructions for Claude Code
