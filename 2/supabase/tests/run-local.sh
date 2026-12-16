#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGPORT PGDATABASE PGUSER PGOPTIONS
pg=$(mktemp -d /tmp/cr-r2-pg.XXXXXX)
trap 'pg_ctl -D "$pg/data" -m immediate -w stop >/dev/null 2>&1 || true; rm -rf "$pg"' EXIT
initdb -D "$pg/data" -A trust > /dev/null
pg_ctl -D "$pg/data" -l "$pg/log" -o "-k $pg -c listen_addresses=''" -w start > /dev/null
export PGHOST="$pg"
psql -v ON_ERROR_STOP=1 postgres -f 2/supabase/tests/local-auth.sql
for f in 2/supabase/migrations/*.sql; do
  case "$f" in
    *round2_final_xp_handoff.sql)
      createdb -T postgres upgrade_rehearsal
      psql -q -v ON_ERROR_STOP=1 upgrade_rehearsal -f 2/supabase/tests/handoff_upgrade.sql
      ;;
  esac
  psql -q -v ON_ERROR_STOP=1 postgres -f "$f"
done
psql -v ON_ERROR_STOP=1 postgres -f 2/supabase/tests/registration.sql
createdb -T postgres round3_rehearsal
psql -v ON_ERROR_STOP=1 postgres -f 2/supabase/tests/round_pipeline.sql
export CRISIS_TEST_PG_SOCKET="$pg" PYTHONDONTWRITEBYTECODE=1
ROUND3_PIPELINE_TEST=1 "${ROUND3_PYTHON:-.venv/bin/python}" -m unittest discover -s 3/tests -k pipeline_snapshot -v
"${ROUND3_PYTHON:-.venv/bin/python}" -m unittest discover -s 3/tests -k linked_workflow -v
