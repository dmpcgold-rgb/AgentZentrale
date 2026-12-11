#!/usr/bin/env bash
# Correct ownership of the application source. Never migrate, clear or recreate the database volume.
set +x
set -euo pipefail
umask 077
export DESK_SECRETS_DIR=/opt/agentzentrale-desk-v2/secrets
base=/opt/agentzentrale-desk-v2/code
project=agentzentrale-desk-v2-fcm
port=8894
dc=(docker compose --project-name "$project" --project-directory "$base" -f "$base/compose.staged.yaml")
gw="$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)"
[[ "$gw" == *:running ]] && systemctl is-active --quiet westbahn-booking.timer
[[ -z "$(ss -H -ltn "sport = :$port")" ]]
[[ -f "$base/Dockerfile" && ! -L "$base/Dockerfile" && -f "$base/compose.staged.yaml" && ! -L "$base/compose.staged.yaml" ]]
grep -Eq '^COPY (\-\-chown=10001:10001 )?desk \./desk$' "$base/Dockerfile"
[[ -z "$("${dc[@]}" ps -q --status running)" ]]
docker volume inspect "$project"_desk_pg >/dev/null
awk '/^MemAvailable:/{exit(!($2>=1300000))}' /proc/meminfo
df -Pk /opt | awk 'END{exit(!($4>=3000000))}'
started=0
cleanup() {
  local ret=$?
  trap - EXIT
  if [[ "$ret" -ne 0 ]]; then
    if [[ "$started" == 1 ]]; then "${dc[@]}" stop >/dev/null 2>&1 || true; fi
    echo DESK_RECOVERY_STOPPED
  fi
  exit "$ret"
}
trap cleanup EXIT
sed 's/^COPY desk \.\/desk$/COPY --chown=10001:10001 desk .\/desk/' "$base/Dockerfile" >"$base/Dockerfile.verified"
grep -Fxq 'COPY --chown=10001:10001 desk ./desk' "$base/Dockerfile.verified"
mv -- "$base/Dockerfile.verified" "$base/Dockerfile"
"${dc[@]}" build --quiet desk >/dev/null 2>&1 || { echo DESK_IMAGE_BUILD_FAILED; exit 1; }
if ! "${dc[@]}" run --rm --no-deps -T --interactive=false --entrypoint python desk -c 'from desk.api import app_from_env; print("DESK_APP_IMPORT_OK")' </dev/null 2>/dev/null | grep -Fxq DESK_APP_IMPORT_OK; then
  echo DESK_APP_IMPORT_FAILED
  exit 1
fi
echo DESK_APP_IMPORT_OK
started=1
"${dc[@]}" up -d --wait --wait-timeout 120 >/dev/null 2>&1 || { echo DESK_HEALTH_START_FAILED; exit 1; }
python3 - "$DESK_SECRETS_DIR/desk_token" "$port" <<'PY'
from urllib.request import build_opener, ProxyHandler, Request
from urllib.error import HTTPError
from pathlib import Path
import json,sys
op=build_opener(ProxyHandler({}))
origin=f"http://127.0.0.1:{sys.argv[2]}"
auth={"Authorization":"Bearer "+Path(sys.argv[1]).read_text().strip()}
assert json.load(op.open(origin+"/health",timeout=8))["ok"] is True
try:
    op.open(origin+"/v1/desk/state",timeout=8)
    raise RuntimeError("Unauthenticated state route")
except HTTPError as err: assert err.code==401
state=json.load(op.open(Request(origin+"/v1/desk/state",headers=auth),timeout=8))
assert not state["running"] and not state["push"]["enabled"] and len(state["agents"])==6
print("PRIVATE_DESK_API_HEALTH_AUTH_OK")
print("MARKET_WORKER_STOPPED_AND_PUSH_NOT_PROVISIONED")
PY
[[ "$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)" == "$gw" ]]
systemctl is-active --quiet westbahn-booking.timer
echo EXISTING_AGENT_AND_WESTBAHN_UNCHANGED
