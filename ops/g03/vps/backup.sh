#!/usr/bin/env bash
# One PostgreSQL backup, encrypted on the existing VPS before upload to R2.
# Production use requires a separate GO and an independent R2/restore check.
set -euo pipefail
umask 077

: "${G03_POSTGRES_CONTAINER:?Required: G03_POSTGRES_CONTAINER}"
: "${G03_PG_USER:?Required: G03_PG_USER}"
: "${G03_AGE_RECIPIENT:?Required: G03_AGE_RECIPIENT}"
: "${G03_BACKUP_DIR:?Required: G03_BACKUP_DIR}"
: "${G03_R2_BUCKET:?Required: G03_R2_BUCKET}"
: "${G03_R2_ENDPOINT:?Required: G03_R2_ENDPOINT}"

[[ "$G03_POSTGRES_CONTAINER" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || { echo 'Invalid container name' >&2; exit 2; }
[[ "$G03_PG_USER" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] || { echo 'Invalid PostgreSQL user' >&2; exit 2; }
[[ "$G03_BACKUP_DIR" == /* && "$G03_BACKUP_DIR" != / ]] || { echo 'G03_BACKUP_DIR must be a dedicated absolute directory' >&2; exit 2; }
[[ "$G03_R2_ENDPOINT" == https://* ]] || { echo 'R2 endpoint must use HTTPS' >&2; exit 2; }
[[ "$G03_R2_BUCKET" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || { echo 'Invalid R2 bucket name' >&2; exit 2; }

for cmd in docker age aws flock mktemp ln sha256sum head realpath stat; do
  command -v "$cmd" >/dev/null || { echo "Missing command: $cmd" >&2; exit 2; }
done
# The operator creates this dedicated directory under a separate installation GO.
# Never chmod an existing path (/. and parent aliases can otherwise target /).
[[ -d "$G03_BACKUP_DIR" && ! -L "$G03_BACKUP_DIR" ]] || { echo 'Existing private backup directory required' >&2; exit 2; }
canonical="$(realpath -e -- "$G03_BACKUP_DIR")"
[[ "$canonical" == "$G03_BACKUP_DIR" && "$canonical" != / ]] || { echo 'Canonical dedicated backup directory required' >&2; exit 2; }
[[ "$(stat -c '%a:%u' -- "$G03_BACKUP_DIR")" == "700:$EUID" ]] || { echo 'Backup directory must be owned by the operator with mode 0700' >&2; exit 2; }

lock="$G03_BACKUP_DIR/.g03.lock"
[[ ! -L "$lock" && ( ! -e "$lock" || -f "$lock" ) ]] || { echo 'Unsafe backup lock refused' >&2; exit 2; }
exec 9>>"$lock"
flock -n 9 || { echo 'Backup already running' >&2; exit 3; }

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
partial="$(mktemp "$G03_BACKUP_DIR/mediapilot_factory-${stamp}-XXXXXXXX.part")"
trap 'rm -f -- "$partial"' EXIT
final="${partial%.part}.dmp.age"

# Capture both statuses: a failed dump must never produce a published backup.
set +e
docker exec "$G03_POSTGRES_CONTAINER" pg_dump -U "$G03_PG_USER" -d mediapilot_factory -Fc \
  | age -r "$G03_AGE_RECIPIENT" > "$partial"
statuses=("${PIPESTATUS[@]}")
set -e
if (( statuses[0] != 0 || statuses[1] != 0 )) || [[ ! -s "$partial" ]] \
  || [[ "$(head -c 21 -- "$partial")" != 'age-encryption.org/v1' ]]; then
  echo 'Backup/encryption failed; nothing uploaded' >&2
  exit 4
fi

# Hard-link creation is atomic and refuses to replace an existing backup.
ln -- "$partial" "$final" || { echo 'Archive name collision; nothing uploaded' >&2; exit 5; }
rm -f -- "$partial"
trap - EXIT

key="g03-backups/mediapilot_factory/$(basename "$final")"
if ! aws --endpoint-url "$G03_R2_ENDPOINT" s3 cp "$final" "s3://$G03_R2_BUCKET/$key" --only-show-errors; then
  echo "Local ciphertext kept: $final; R2 upload failed" >&2
  exit 6
fi

printf 'LOCAL_ENCRYPTED_R2_UPLOAD_REPORTED; independent readback and restore still required\n'
printf 'file=%s sha256=%s\n' "$final" "$(sha256sum "$final" | cut -d ' ' -f1)"
