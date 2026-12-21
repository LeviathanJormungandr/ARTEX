#!/usr/bin/env bash
# Restore one plain pg_dump archive into an empty database.
set -euo pipefail
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo "usage: bash scripts/restore.sh path/to/artex-db-<timestamp>.sql.gz" >&2
  exit 2
fi
dump="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
cd "$(dirname "$0")/.."
# Check the trailer before psql sees any SQL. A pipe failure alone could
# otherwise arrive after a transaction containing only a prefix committed.
gzip -t "$dump"
gzip -dc "$dump" | docker compose exec -T postgres \
  sh -c 'exec psql -X --set=ON_ERROR_STOP=1 --single-transaction -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -'
echo "database restore complete"
