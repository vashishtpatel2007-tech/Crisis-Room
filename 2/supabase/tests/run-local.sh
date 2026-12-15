#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
pg=$(mktemp -d /tmp/cr-r2-pg.XXXXXX)
trap 'pg_ctl -D "$pg/data" -m immediate -w stop >/dev/null 2>&1 || true; rm -rf "$pg"' EXIT
initdb -D "$pg/data" -A trust > /dev/null
pg_ctl -D "$pg/data" -l "$pg/log" -o "-k $pg -c listen_addresses=''" -w start > /dev/null
export PGHOST="$pg"
psql -v ON_ERROR_STOP=1 postgres <<'SQL'
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create schema storage;
create table storage.buckets(id text primary key,name text not null,public boolean not null);
create table auth.users(id uuid primary key, raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to anon,authenticated,service_role;
SQL
for f in 2/supabase/migrations/*.sql; do
  case "$f" in
    *round2_final_xp_handoff.sql)
      createdb -T postgres upgrade_rehearsal
      psql -q -v ON_ERROR_STOP=1 upgrade_rehearsal -f 2/supabase/tests/handoff_upgrade.sql
      ;;
  esac
  psql -q -v ON_ERROR_STOP=1 postgres -f "$f"
done
createdb -T postgres round3_rehearsal
psql -v ON_ERROR_STOP=1 postgres -f 2/supabase/tests/round_pipeline.sql
ROUND3_DATABASE_URL="host=$pg dbname=round3_rehearsal" PYTHONDONTWRITEBYTECODE=1 \
  "${ROUND3_PYTHON:-.venv/bin/python}" -m unittest discover -s 3/tests -k linked_workflow -v
