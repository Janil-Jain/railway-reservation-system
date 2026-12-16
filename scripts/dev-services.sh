#!/usr/bin/env bash
# Runs PostgreSQL 16 and Redis 7 as plain local processes (no Docker needed).
# Data lives in ./.dev-data (git-ignored). Prefer infra/docker-compose.yml where Docker works.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$ROOT/.dev-data"
PGBIN="$(ls -d /usr/lib/postgresql/16/bin 2>/dev/null || dirname "$(command -v pg_ctl)")"
PGDATA="$DATA/pg"
RUN_AS=()
# initdb/postgres refuse to run as root; drop to the postgres user when needed.
if [ "$(id -u)" = "0" ]; then RUN_AS=(runuser -u postgres --); fi

start() {
  mkdir -p "$DATA"
  if [ ! -d "$PGDATA" ]; then
    mkdir -p "$PGDATA"; [ ${#RUN_AS[@]} -gt 0 ] && chown -R postgres "$DATA"
    "${RUN_AS[@]}" "$PGBIN/initdb" -D "$PGDATA" -U postgres --auth=trust -E UTF8 >/dev/null
  fi
  if ! "${RUN_AS[@]}" "$PGBIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; then
    "${RUN_AS[@]}" "$PGBIN/pg_ctl" -D "$PGDATA" -l "$DATA/pg.log" -w \
      -o "-c listen_addresses=localhost -c port=5432 -k /tmp" start >/dev/null
  fi
  psql -h localhost -U postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='railway'" | grep -q 1 ||
    psql -h localhost -U postgres -qc "CREATE ROLE railway LOGIN PASSWORD 'railway' CREATEDB"
  psql -h localhost -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='railway'" | grep -q 1 ||
    psql -h localhost -U postgres -qc "CREATE DATABASE railway OWNER railway"
  if ! redis-cli -p 6379 ping >/dev/null 2>&1; then
    redis-server --port 6379 --dir "$DATA" --appendonly yes --maxmemory-policy noeviction \
      --daemonize yes --logfile "$DATA/redis.log"
  fi
  status
}
stop() {
  redis-cli -p 6379 shutdown >/dev/null 2>&1 || true
  [ -d "$PGDATA" ] && "${RUN_AS[@]}" "$PGBIN/pg_ctl" -D "$PGDATA" -m fast stop >/dev/null 2>&1 || true
  echo "services stopped"
}
status() {
  printf 'postgres: '; pg_isready -h localhost -p 5432 | sed 's/.*- //'
  printf 'redis:    '; redis-cli -p 6379 ping 2>/dev/null || echo "down"
}
case "${1:-status}" in start) start ;; stop) stop ;; status) status ;; *) echo "usage: $0 start|stop|status"; exit 1 ;; esac
