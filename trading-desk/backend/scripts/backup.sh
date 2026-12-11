#!/usr/bin/env bash
# Run from the Compose directory. Only an age public recipient is accepted.
set -euo pipefail
umask 077
: "${DESK_BACKUP_AGE_RECIPIENT:?age public recipient required}"
: "${DESK_BACKUP_DIR:?private backup directory required}"
case "$DESK_BACKUP_AGE_RECIPIENT" in age1*) ;; *) exit 2 ;; esac
test -d "$DESK_BACKUP_DIR"
archive="$DESK_BACKUP_DIR/trading-desk-$(date -u +%Y%m%dT%H%M%SZ).pgdump.age"
tmp=$(mktemp "$DESK_BACKUP_DIR/.desk-XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
docker compose exec -T db pg_dump --no-owner --no-acl -Fc -U desk desk |
  age -r "$DESK_BACKUP_AGE_RECIPIENT" -o "$tmp"
test -s "$tmp"
ln -- "$tmp" "$archive"
printf '%s\n' "$archive"
