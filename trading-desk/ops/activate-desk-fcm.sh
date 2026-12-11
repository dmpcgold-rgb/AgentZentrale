#!/usr/bin/env bash
# Runs only on the existing Oracle host. Never prints credential contents.
set +x
set -euo pipefail
umask 077
root=/opt/agentzentrale-desk-v2
project=agentzentrale-desk-v2-fcm
port=8894
export DESK_SECRETS_DIR="$root/secrets"
key="$DESK_SECRETS_DIR/fcm-service-account.json"
[[ -f "$key" && ! -L "$key" ]] || { echo DESK_FCM_FILE_MISSING; exit 1; }
[[ "$(stat -c '%u:%a:%h' "$key")" == 10001:400:1 ]] || { echo DESK_FCM_FILE_UNSAFE; exit 1; }
python3 - "$key" <<'PY'
import json,re,sys
try:
    with open(sys.argv[1]) as f: v=json.load(f)
    assert v["project_id"]=="agentzentrale-trading-desk"
    assert v["type"]=="service_account"
    assert re.fullmatch(r"trading-desk-push(?:-[a-z0-9-]+)?@agentzentrale-trading-desk\.iam\.gserviceaccount\.com",v["client_email"])
    assert v["private_key"].startswith("-----BEGIN PRIVATE KEY-----")
    assert v["token_uri"]=="https://oauth2.googleapis.com/token"
except Exception:
    print("DESK_FCM_FILE_WRONG_ACCOUNT")
    raise SystemExit(1)
PY
base="$root/code"
before=(docker compose --project-name "$project" --project-directory "$base" -f "$base/compose.staged.yaml")
after=(docker compose --project-name "$project" --project-directory "$base" -f "$base/compose.oracle-fcm.yaml")
gw="$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)"
[[ "$gw" == *:running ]] && systemctl is-active --quiet westbahn-booking.timer
desk="$("${before[@]}" ps -q desk)"
[[ -n "$desk" ]]
[[ "$(docker inspect -f '{{.State.Health.Status}}' "$desk")" == healthy ]]
db="$("${before[@]}" ps -q db)"
queue="$("${before[@]}" ps -q queue)"
changed=0
recover() {
    local rc=$?
    trap - EXIT
    if [[ "$rc" -ne 0 && "$changed" == 1 ]]; then
        "${before[@]}" up -d --wait --wait-timeout 75 --no-build --no-deps --force-recreate desk >/dev/null 2>&1 || { echo DESK_FCM_RESTORE_CHECK_FAILED; exit "$rc"; }
        echo DESK_FCM_ROLLED_BACK
    fi
    exit "$rc"
}
trap recover EXIT
"${after[@]}" config --quiet
py=$(cat <<'PY'
import os
import httpx
from google.auth.transport.requests import Request
from google.oauth2.service_account import Credentials
project=os.environ["DESK_FCM_PROJECT"]
def status(name): print(name,flush=True)
try:
    cred=Credentials.from_service_account_file(os.environ["DESK_FCM_ACCOUNT_FILE"],
        scopes=["https://www.googleapis.com/auth/firebase.messaging"])
    cred.refresh(Request())
except Exception:
    status("DESK_FCM_AUTH_FAILED")
    raise SystemExit(1)
try:
    r=httpx.post(f"https://fcm.googleapis.com/v1/projects/{project}/messages:send",timeout=10,
        headers={"Authorization":"Bearer "+cred.token},json={
            "validate_only":True,
            "message":{"topic":"desk-config-validation","data":{"check":"desk"}}})
except Exception:
    status("DESK_FCM_VALIDATION_TRANSPORT_FAILED")
    raise SystemExit(1)
if r.status_code != 200:
    status("DESK_FCM_VALIDATION_HTTP_"+str(r.status_code))
    raise SystemExit(1)
status("DESK_FCM_GOOGLE_VALIDATED_NO_NOTIFICATION_SENT")
PY
)
set +e
probe=$("${after[@]}" run --rm --no-deps -T --interactive=false --entrypoint python desk -c "$py" </dev/null 2>/dev/null)
res=$?
set -e
echo "$probe" | grep -Ex 'DESK_FCM_(GOOGLE_VALIDATED_NO_NOTIFICATION_SENT|AUTH_FAILED|VALIDATION_TRANSPORT_FAILED|VALIDATION_HTTP_[0-9]{3})' || { echo DESK_FCM_TEST_NO_RESULT; exit 1; }
[[ "$res" == 0 ]]
changed=1
"${after[@]}" up -d --wait --wait-timeout 100 --no-build --no-deps --force-recreate desk >/dev/null 2>&1 || { echo DESK_FCM_START_FAILED; exit 1; }
python3 - "$DESK_SECRETS_DIR/desk_token" "$port" <<'PY'
import json,sys
from pathlib import Path
from urllib.request import build_opener, ProxyHandler, Request
token=Path(sys.argv[1]).read_text().strip()
url=f"http://127.0.0.1:{sys.argv[2]}/v1/desk/state"
d=json.load(build_opener(ProxyHandler({})).open(Request(url,headers={"Authorization":"Bearer "+token}),timeout=8))
assert d["push"]["enabled"] and d["running"] is False
print("DESK_FCM_BACKEND_ENABLED_WORKER_PAUSED")
PY
[[ "$db" == "$("${after[@]}" ps -q db)" && "$queue" == "$("${after[@]}" ps -q queue)" ]]
[[ "$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)" == "$gw" ]]
systemctl is-active --quiet westbahn-booking.timer
echo EXISTING_AGENT_AND_WESTBAHN_UNCHANGED
