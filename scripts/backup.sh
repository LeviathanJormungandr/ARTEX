#!/usr/bin/env bash
# Backup the ARTEX database (and optionally the data directory) with rotation.
#
# Usage:
#   scripts/backup.sh [--with-data] [--keep N] [--output-dir DIR]
#
#   --with-data    also archive the bind-mounted data/ directory (worker
#                  artifacts, evidence, skills state) as a tar.gz
#   --keep N       number of backups per type (default 14). Paired backups
#                  and database-only backups have independent retention.
#   --output-dir   where to write (default backups/, relative to the repo root)
#
# The database dump runs inside the postgres compose service, so no psql client
# is needed on the host. Restore into an empty database:
#   bash scripts/restore.sh backups/artex-db-<timestamp>.sql.gz
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

usage() { sed -n '2,16p' "$0" | sed -E 's/^# ?//'; }

KEEP=14
OUTPUT_DIR="backups"
WITH_DATA=0
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP="${2:?}"; shift 2 ;;
    --output-dir) OUTPUT_DIR="${2:?}"; shift 2 ;;
    --with-data) WITH_DATA=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done
# 0* rejects 0, which would make prune delete the dump this run just wrote, and
# leading zeros, which $((KEEP + 1)) would read as octal.
case "$KEEP" in (*[!0-9]*|''|0*) echo "--keep must be a positive integer" >&2; exit 2 ;; esac

mkdir -p "$OUTPUT_DIR"
TS=$(date -u +%Y%m%dT%H%M%SZ)
DB_OUT="$OUTPUT_DIR/artex-db-$TS.sql.gz"

COMPOSE_CMD=()
detect_compose() {
  local ver
  if docker compose version >/dev/null 2>&1; then
    COMPOSE_CMD=(docker compose)
    return 0
  elif command -v docker-compose >/dev/null 2>&1; then
    ver="$(docker-compose --version 2>/dev/null || true)"
    if [[ "$ver" =~ version[[:space:]]+v?([2-9]|[1-9][0-9]+)\. ]]; then
      COMPOSE_CMD=(docker-compose)
      return 0
    fi
  fi
  return 1
}
detect_compose || { echo "Compose v2 ('docker compose' or standalone 'docker-compose' v2) not found" >&2; exit 1; }

# Stage on the destination filesystem. Nothing is published until every
# requested component passes validation. The dump is the completion marker.
DATA_OUT="$OUTPUT_DIR/artex-data-$TS.tar.gz"
stage="$OUTPUT_DIR/.artex-backup-$TS"
mkdir "$stage" || { echo "backup already in progress for $TS" >&2; exit 1; }
cleanup() {
  if [ ! -e "$DB_OUT" ] && [ "$stage/data.tar.gz" -ef "$DATA_OUT" ]; then
    rm -f -- "$DATA_OUT"
  fi
  rm -f -- "$stage/db.sql.gz" "$stage/data.tar.gz"
  rmdir -- "$stage"
}
trap cleanup EXIT
if [ -e "$DB_OUT" ] || [ -e "$DATA_OUT" ]; then
  echo "refusing to overwrite backup $TS" >&2
  exit 1
fi
if ! "${COMPOSE_CMD[@]}" exec -T postgres sh -c 'exec pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$stage/db.sql.gz"; then
  echo "pg_dump failed (is the stack running?)" >&2
  exit 1
fi
gzip -t "$stage/db.sql.gz"
if [ "$WITH_DATA" -eq 1 ]; then
  # Only the host bind mount is supported here. See docs/OPS.md for named volumes.
  if ! tar -czf "$stage/data.tar.gz" data; then
    echo "data archive failed; no backup published" >&2
    exit 1
  fi
  gzip -t "$stage/data.tar.gz"
  ln "$stage/data.tar.gz" "$DATA_OUT"
fi
ln "$stage/db.sql.gz" "$DB_OUT"
echo "wrote $DB_OUT"
if [ "$WITH_DATA" -eq 1 ]; then echo "wrote $DATA_OUT"; fi

# UTC timestamps sort chronologically. Rotate pairs together, independently
# of DB-only runs, including backups written by earlier versions.
shopt -s nullglob
dumps=("$OUTPUT_DIR"/artex-db-????????T??????Z.sql.gz)
kept=0
for ((i=${#dumps[@]}-1; i>=0; i--)); do
  dump=${dumps[i]}
  stamp=${dump##*/artex-db-}
  stamp=${stamp%.sql.gz}
  [[ "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || continue
  data="$OUTPUT_DIR/artex-data-$stamp.tar.gz"
  paired=0
  if [ -f "$data" ]; then paired=1; fi
  [ "$paired" -eq "$WITH_DATA" ] || continue
  kept=$((kept + 1))
  if [ "$kept" -gt "$KEEP" ]; then
    echo "pruning backup $stamp"
    rm -f -- "$dump"
    if [ "$paired" -eq 1 ]; then rm -f -- "$data"; fi
  fi
done
echo "backup complete ($KEEP newest of this type kept)"
