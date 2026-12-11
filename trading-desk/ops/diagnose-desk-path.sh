#!/usr/bin/env bash
set +x
set -euo pipefail
export DESK_SECRETS_DIR=/opt/agentzentrale-desk-v2/secrets
base=/opt/agentzentrale-desk-v2/code
[[ -f "$base/compose.staged.yaml" ]] || { echo DESK_FILES_MISSING; exit 0; }
dc=(docker compose --project-name agentzentrale-desk-v2-fcm --project-directory "$base" -f "$base/compose.staged.yaml")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
for service in db queue desk; do
  cid=$("${dc[@]}" ps -aq "$service")
  if [[ -z "$cid" ]]; then echo "$service:missing"; continue; fi
  docker inspect -f "$service:{{.State.Status}}:{{.State.ExitCode}}:{{.State.OOMKilled}}" "$cid"
  if [[ "$service" == desk ]]; then
    # Inspect only file-mode bits from the public application source, not secrets.
    modes=$(docker cp "$cid:/app/desk" - 2>/dev/null | tar -tvf - 2>/dev/null | awk '{ if ($1 ~ /^d.rwx------/ || substr($1,1,10)=="drwx------" || substr($1,1,10)=="-rw-------") n++ } END{ print n+0 }' || true)
    if [[ "${modes:-0}" =~ ^[0-9]+$ && "${modes:-0}" -gt 0 ]]; then echo desk:root_only_source; fi
  fi
  docker logs --tail 160 "$cid" >"$tmp/$service" 2>&1 || true
  python3 - "$service" "$tmp/$service" <<'PY'
from pathlib import Path
import re,sys
data=Path(sys.argv[2]).read_text(errors="replace")
for k,regex in {
"secret_access":r'permission denied.*(?:secrets|password)|(?:secrets|password).*permission denied',
"pg_invalid_auth":r'password authentication failed|no password supplied',
"pg_wait_failure":r'connection refused|could not translate host name|connection timeout',
"pg_permissions":r'permission denied|wrong ownership|could not change permissions',
"pg_ready":r'database system is ready to accept connections',
"python_module":r'ModuleNotFoundError|ImportError',
"python_validation":r'ValueError|ValidationError',
"python_src_permission":r'(?:PermissionError|Permission denied)[^\n]*(?:/app/desk|__init__\.py|api\.py)',
"python_other_permission":r'PermissionError',
"python_readonly":r'Read-only file system',
"python_ok":r'application startup complete',
"redis_ready":r'Ready to accept connections',
"memory":r'out of memory|allocation failed',
"image":r'exec format error|could not load shared library',
}.items():
    if re.search(regex,data,re.I):print(sys.argv[1]+":"+k)
PY
done
if systemctl is-active --quiet westbahn-booking.timer && [[ "$(docker inspect -f '{{.State.Status}}' agentzentrale-agentzentrale-1)" == running ]]; then echo EXISTING_AGENT_AND_WESTBAHN_OK; fi
