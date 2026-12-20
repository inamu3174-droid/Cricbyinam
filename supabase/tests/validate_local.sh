#!/usr/bin/env bash
# Validate the migrations against a throwaway local Postgres with a minimal Supabase stub
# (auth.users, auth.uid(), storage.*, roles). This is NOT a substitute for testing on a real
# Supabase project, but it catches SQL errors, RLS mistakes and idempotency bugs.
set -euo pipefail
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
DIR=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
PORT=${PGPORT:-54329}
export PGPASSWORD=x
# initdb / pg_ctl refuse to run as root, so use the postgres user if we are root.
RUN=""
if [ "$(id -u)" = "0" ]; then
  chown -R postgres "$WORK" 2>/dev/null || true
  RUN="su postgres -c"
fi
sh() { if [ -n "$RUN" ]; then $RUN "$*"; else bash -c "$*"; fi; }
cleanup() { sh "$PGBIN/pg_ctl -D $WORK/data -m immediate stop" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

sh "$PGBIN/initdb -D $WORK/data -A trust >/dev/null"
sh "$PGBIN/pg_ctl -D $WORK/data -o '-p $PORT -k $WORK' -l $WORK/log -w start >/dev/null"
PSQL="psql -h $WORK -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"

$PSQL -d postgres -c "create database t" >/dev/null
$PSQL -d t -f "$DIR/tests/stub_supabase.sql"
for f in "$DIR"/migrations/*.sql; do echo "applying $(basename "$f")"; $PSQL -d t -f "$f"; done
echo "running behaviour tests"
$PSQL -d t -f "$DIR/tests/behaviour.sql"
echo "ALL SQL CHECKS PASSED"
