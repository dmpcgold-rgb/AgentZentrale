#!/usr/bin/env bash
# Run root-side with immutable verified source and no provisioned Firebase credentials.
set +x
set -euo pipefail
umask 077
root=/opt/agentzentrale-desk-v2
proj=agentzentrale-desk-v2-fcm
port=8894
gateway=agentzentrale-agentzentrale-1
[[ "$(id -u)" == 0 && ! -e "$root" && ! -L "$root" ]] || { echo STAGING_EXISTS; exit 1; }
gw="$(docker inspect -f '{{.Id}}:{{.State.Status}}' "$gateway")"
[[ "$gw" == *:running ]] && systemctl is-active --quiet westbahn-booking.timer
[[ -z "$(ss -H -ltn "sport = :$port")" ]]
[[ -z "$(docker ps -aq --filter label=com.docker.compose.project="$proj")" ]]
! docker volume inspect "$proj"_desk_pg >/dev/null 2>&1
awk '/^MemAvailable:/{exit(!($2>=1300000))}' /proc/meminfo
df -Pk /opt | awk 'END{exit(!($4>=3000000))}'
docker compose version >/dev/null
mkdir -m 0700 "$root"
install -d -m 0700 "$root/code" "$root/secrets"
src="$1"
for file in Dockerfile requirements.txt .dockerignore compose.oracle-fcm.yaml; do
  install -m 0644 "$src/$file" "$root/code/$file"
done
cp -R "$src/desk" "$root/code/desk"
# Build the isolated service without enabling FCM or any market worker.
sed -e '/^[ ]*DESK_FCM_PROJECT:/d' -e '/^[ ]*DESK_FCM_ACCOUNT_FILE:/d' -e 's/, desk_fcm_account]$/]/' \
    -e '/^  desk_fcm_account:/,$d' "$root/code/compose.oracle-fcm.yaml" >"$root/code/compose.staged.yaml"
for file in desk_token desk_audit_key desk_db_password; do
  openssl rand -hex 32 >"$root/secrets/$file"
  chmod 0444 "$root/secrets/$file"
done
export DESK_SECRETS_DIR="$root/secrets"
dc=(docker compose --project-name "$proj" --project-directory "$root/code" -f "$root/code/compose.staged.yaml")
started=0
cleanup() {
  local ret=$?
  trap - EXIT
  if [[ "$ret" -ne 0 ]]; then
    if [[ "$started" == 1 ]]; then "${dc[@]}" stop >/dev/null 2>&1 || true; fi
    echo DESK_STAGING_ABORTED
  fi
  exit "$ret"
}
trap cleanup EXIT
"${dc[@]}" config --quiet
"${dc[@]}" build --quiet >/dev/null 2>&1 || { echo DESK_IMAGE_BUILD_FAILED; exit 1; }
started=1
"${dc[@]}" up -d --wait --wait-timeout 120 >/dev/null 2>&1 || { echo DESK_HEALTH_START_FAILED; exit 1; }
python3 - "$root/secrets/desk_token" "$port" <<'PY'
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
[[ "$(docker inspect -f '{{.Id}}:{{.State.Status}}' "$gateway")" == "$gw" ]]
systemctl is-active --quiet westbahn-booking.timer
echo EXISTING_AGENT_AND_WESTBAHN_UNCHANGED
