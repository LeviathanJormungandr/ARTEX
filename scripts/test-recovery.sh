#!/usr/bin/env bash
# Exercise production shell helpers in a disposable tree with no Docker daemon.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/scripts" "$work/bin"
cp scripts/backup.sh scripts/restore.sh "$work/scripts/"
cp .env.example "$work/"
grep -Fxq 'secret.key' .dockerignore
grep -Fxq '.env.install.*' .dockerignore
sed -n '/^ok(){/p; /^info(){/p; /^die(){/p; /^rand(){/p; /^normalize_env(){/,/^}/p; /^prepare_docker_env() (/,/^)/p' install.sh > "$work/env.sh"
cd "$work"
# shellcheck disable=SC1091
source ./env.sh
fail() { echo "FAIL: $*" >&2; exit 1; }

if printf '\n' | prepare_docker_env 2>/dev/null; then fail 'accepted interrupted prompt'; fi
[ ! -e .env ] || fail 'cancelled install published a file'
cp .env.example .env
if prepare_docker_env 2>/dev/null; then fail 'accepted template on retry'; fi
rm .env
printf '\n\n' | prepare_docker_env
grep -Eq '^POSTGRES_PASSWORD=[a-zA-Z0-9]+$' .env || fail 'no generated password'
cp .env before
prepare_docker_env
cmp before .env
case "$(uname)" in Linux*) [ "$(stat -c %a .env)" = 600 ] || fail 'public .env' ;; esac
echo "PASS: installer interruption, sample rejection, generation and reuse"

cat > bin/docker <<'STUB'
#!/usr/bin/env bash
set -eu
case "$*" in
  "compose version") exit 0 ;;
  *pg_dump*) echo 'SELECT 1;'; exit "${FAIL_DUMP:-0}" ;;
  *psql*)
    [[ "$*" == *ON_ERROR_STOP=1* && "$*" == *--single-transaction* && "$*" == *"-f -"* ]] || exit 2
    cat > received
    exit "${FAIL_SQL:-0}" ;;
  *) exit 3 ;;
esac
STUB
cat > bin/date <<'STUB'
#!/usr/bin/env bash
echo "20260401T00000${RUN}Z"
STUB
chmod +x bin/docker bin/date
export PATH="$PWD/bin:$PATH"
backup() { RUN="$1" bash scripts/backup.sh --with-data --keep 2; }
mkdir data
echo test > data/item
backup 1
mv data absent
if backup 2 2>/dev/null; then fail 'missing data accepted'; fi
mv absent data
if FAIL_DUMP=1 backup 3 2>/dev/null; then fail 'partial dump accepted'; fi
[ ! -e backups/artex-db-20260401T000002Z.sql.gz ] || fail 'archive failure published dump'
[ ! -e backups/artex-db-20260401T000003Z.sql.gz ] || fail 'partial dump published'
backup 4
RUN=5 bash scripts/backup.sh --keep 1
backup 6
if backup 6 2>/dev/null; then fail 'overwrote existing pair'; fi
[ ! -e backups/artex-db-20260401T000001Z.sql.gz ] && [ ! -e backups/artex-data-20260401T000001Z.tar.gz ] || fail 'old pair retained'
for n in 4 6; do
  gzip -t "backups/artex-db-20260401T00000$n"Z.sql.gz
  tar -tzf "backups/artex-data-20260401T00000$n"Z.tar.gz | grep -q data/item
done
[ -f backups/artex-db-20260401T000005Z.sql.gz ] || fail 'db-only backup pruned by pair'
echo "PASS: failed archive and dump, retention, collision and integrity"
dump=backups/artex-db-20260401T000006Z.sql.gz
head -c 12 "$dump" > truncated.gz
if bash scripts/restore.sh truncated.gz 2>/dev/null; then fail 'corrupt dump accepted'; fi
[ ! -e received ] || fail 'psql ran on corrupt input'
if FAIL_SQL=3 bash scripts/restore.sh "$dump"; then fail 'SQL error ignored'; fi
bash scripts/restore.sh "$dump"
grep -Fxq 'SELECT 1;' received
echo "PASS: restore preflight, SQL error propagation and success"
