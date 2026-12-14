#!/bin/sh
# Give the film a database holding exactly what `pnpm db:seed` creates.
#
# The takes are recorded in story order and each one writes: the dinner is
# added, the assistant adds the pastries, the group is settled. Recording a
# second time on top of the first would film a group that is already square,
# so every recording starts here.
#
# It drops and recreates ONE database, named by FILM_DATABASE (default
# `balancia_film`), on the development stack's PostgreSQL. It refuses the
# names the development and end-to-end databases use.
set -eu

DATABASE="${FILM_DATABASE:-balancia_film}"
CONTAINER="${FILM_DB_CONTAINER:-balancia-dev-db}"
PORT="${FILM_DB_PORT:-55432}"

case "$DATABASE" in
  balancia | balancia_e2e | postgres)
    echo "Refusing to drop '$DATABASE': that is not a film database." >&2
    exit 1
    ;;
esac

cd "$(dirname "$0")/../.."

docker exec "$CONTAINER" psql -U balancia -d postgres -q \
  -c "DROP DATABASE IF EXISTS \"$DATABASE\" WITH (FORCE)" \
  -c "CREATE DATABASE \"$DATABASE\""

export DATABASE_URL="postgres://balancia:balancia@127.0.0.1:$PORT/$DATABASE"
export APP_URL="${BASE:-http://localhost:3004}"
export AUTH_SECRET="${AUTH_SECRET:-film-only-secret-0123456789abcdef0123456789abcdef}"
export NODE_ENV=development
export LOG_LEVEL=warn

pnpm --silent db:migrate >/dev/null
pnpm --silent db:seed >/dev/null
echo "Seeded $DATABASE."
