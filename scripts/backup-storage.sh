#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: scripts/backup-storage.sh

Downloads post-images, stories, and post-videos from the linked remote Supabase
project into a timestamped directory. Configure BACKUP_ROOT, BACKUP_TIMESTAMP,
and optionally BACKUP_S3_URI.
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
snapshot_dir="$backup_root/storage/$timestamp"
if [[ -e "$snapshot_dir" ]]; then
  printf 'Error: refusing to overwrite existing storage snapshot: %s\n' "$snapshot_dir" >&2
  exit 1
fi
mkdir -p "$snapshot_dir"

for bucket in post-images stories post-videos; do
  printf 'Downloading Storage bucket: %s\n' "$bucket"
  supabase storage cp --remote --recursive "ss:///$bucket" "$snapshot_dir"
done
printf 'Storage snapshot saved: %s\n' "$snapshot_dir"

if [[ -n "${BACKUP_S3_URI:-}" ]]; then
  destination="${BACKUP_S3_URI%/}/storage/$timestamp"
  aws s3 sync "$snapshot_dir" "$destination" --only-show-errors --sse AES256
  printf 'Storage snapshot copied to S3: %s\n' "$destination"
fi
