#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: scripts/backup-db.sh

Creates a timestamped SQL snapshot from the linked remote Supabase project.
Configure BACKUP_ROOT, BACKUP_TIMESTAMP, and optionally BACKUP_S3_URI.
SUPABASE_DB_PASSWORD can be set for non-interactive runs.
EOF
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi
if [[ $# -gt 0 ]]; then
  usage >&2
  exit 2
fi
if ! command -v supabase >/dev/null 2>&1; then
  printf 'Error: Supabase CLI is required (https://supabase.com/docs/guides/cli).\n' >&2
  exit 1
fi
if [[ -n "${BACKUP_S3_URI:-}" ]]; then
  if [[ "$BACKUP_S3_URI" != s3://* ]]; then
    printf 'Error: BACKUP_S3_URI must start with s3://.\n' >&2
    exit 2
  fi
  if ! command -v aws >/dev/null 2>&1; then
    printf 'Error: AWS CLI is required when BACKUP_S3_URI is set.\n' >&2
    exit 1
  fi
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/.." && pwd)"
cd "$repo_root"

timestamp="${BACKUP_TIMESTAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"
if [[ ! "$timestamp" =~ ^[A-Za-z0-9._-]+$ ]]; then
  printf 'Error: BACKUP_TIMESTAMP may contain only letters, numbers, dots, underscores, and hyphens.\n' >&2
  exit 2
fi

backup_root="${BACKUP_ROOT:-$repo_root/backups}"
database_dir="$backup_root/database"
snapshot="$database_dir/iconi-db-$timestamp.sql"
mkdir -p "$database_dir"
if [[ -e "$snapshot" ]]; then
  printf 'Error: refusing to overwrite existing snapshot: %s\n' "$snapshot" >&2
  exit 1
fi

temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/iconi-db-backup.XXXXXX")"
trap 'rm -rf -- "$temp_dir"' EXIT
db_args=(--remote)
if [[ -n "${SUPABASE_DB_PASSWORD:-}" ]]; then
  db_args+=(--password "$SUPABASE_DB_PASSWORD")
fi

printf 'Dumping remote Supabase roles, schema, and data...\n'
supabase db dump "${db_args[@]}" --role-only --file "$temp_dir/roles.sql"
supabase db dump "${db_args[@]}" --file "$temp_dir/schema.sql"
supabase db dump "${db_args[@]}" --data-only --use-copy --file "$temp_dir/data.sql"
cat "$temp_dir/roles.sql" "$temp_dir/schema.sql" "$temp_dir/data.sql" > "$temp_dir/snapshot.sql"
chmod 600 "$temp_dir/snapshot.sql"
mv -- "$temp_dir/snapshot.sql" "$snapshot"
printf 'Database snapshot saved: %s\n' "$snapshot"

if [[ -n "${BACKUP_S3_URI:-}" ]]; then
  aws s3 cp "$snapshot" "${BACKUP_S3_URI%/}/database/$(basename "$snapshot")" \
    --only-show-errors --sse AES256
  printf 'Database snapshot copied to S3: %s\n' "${BACKUP_S3_URI%/}/database/$(basename "$snapshot")"
fi
