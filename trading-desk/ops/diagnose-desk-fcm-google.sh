#!/usr/bin/env bash
set +x
set -euo pipefail
export DESK_SECRETS_DIR=/opt/agentzentrale-desk-v2/secrets
base=/opt/agentzentrale-desk-v2/code
py=$(cat <<'PY'
import os
import httpx
from google.auth.transport.requests import Request
from google.oauth2.service_account import Credentials
project=os.environ["DESK_FCM_PROJECT"]
try:
    cred=Credentials.from_service_account_file(os.environ["DESK_FCM_ACCOUNT_FILE"],
        scopes=["https://www.googleapis.com/auth/firebase.messaging"])
    cred.refresh(Request())
except Exception:
    print("FCM_AUTH_FAILED")
    raise SystemExit(1)
r=httpx.post(f"https://fcm.googleapis.com/v1/projects/{project}/messages:send",timeout=10,
    headers={"Authorization":"Bearer "+cred.token},json={
        "validate_only":True,"message":{"topic":"desk-config-validation","data":{"check":"desk"}}})
if r.status_code==200:
    print("FCM_DRY_OK")
    raise SystemExit(0)
try: error=r.json().get("error") or {}
except ValueError: error={}
details=error.get("details") or []
msg=str(error.get("message",""))
reasons={d.get("reason") for d in details if isinstance(d,dict) and isinstance(d.get("reason"),str)}
if "SERVICE_DISABLED" in reasons or "has not been used" in msg or "it is disabled" in msg:
    print("FCM_API_DISABLED")
elif "IAM_PERMISSION_DENIED" in reasons or "cloudmessaging.messages.create" in msg:
    print("FCM_MISSING_SEND_PERMISSION")
elif "ACCESS_TOKEN_SCOPE_INSUFFICIENT" in reasons:
    print("FCM_SCOPE_INSUFFICIENT")
elif r.status_code==403:
    print("FCM_DENIED_OTHER")
else:
    print("FCM_OTHER_HTTP_"+str(r.status_code))
PY
)
docker compose --project-name agentzentrale-desk-v2-fcm --project-directory "$base" -f "$base/compose.oracle-fcm.yaml" run --rm --no-deps -T --interactive=false --entrypoint python desk -c "$py" </dev/null 2>/dev/null
