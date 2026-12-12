#!/usr/bin/env bash
# Executed on the existing Oracle host, only updates the isolated Desk service.
set +x
set -euo pipefail
umask 077
root=/opt/agentzentrale-desk-v2
base="$root/code"
project=agentzentrale-desk-v2-fcm
export DESK_SECRETS_DIR="$root/secrets"
dc=(docker compose --project-name "$project" --project-directory "$base" -f "$base/compose.oracle-fcm.yaml")
files=(api.py market.py alpaca_market.py regional_equities.json)
exec 9>/run/lock/agentzentrale-desk-market-update
flock -n 9
[[ -d "$base/desk" && ! -L "$base/desk" && -f "$base/compose.oracle-fcm.yaml" ]]
gw="$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)"
[[ "$gw" == *:running ]] && systemctl is-active --quiet westbahn-booking.timer
desk="$("${dc[@]}" ps -q desk)"
db="$("${dc[@]}" ps -q db)"
queue="$("${dc[@]}" ps -q queue)"
[[ -n "$desk" && -n "$db" && -n "$queue" ]]
awk '/^MemAvailable:/{exit(!($2>=700000))}' /proc/meminfo
df -Pk /opt | awk 'END{exit(!($4>=1500000))}'
old_image="$(docker inspect -f '{{.Image}}' "$desk")"
image_name="$(docker inspect -f '{{.Config.Image}}' "$desk")"
[[ "$image_name" == agentzentrale-desk-v2-fcm-desk* ]]
backup="$(mktemp -d "$root/market-update.XXXXXX")"
mkdir -p "$backup/source" "$backup/new"
changed=0
recreating=0
recover() {
   local ret=$?
   trap - EXIT
   if (( ret != 0 && changed )); then
      for f in "${files[@]}"; do
         if [[ -f "$backup/source/$f" ]]; then cp -a -- "$backup/source/$f" "$base/desk/$f"; else rm -f -- "$base/desk/$f"; fi
      done
      docker tag "$old_image" "$image_name" >/dev/null 2>&1 || true
      if (( recreating )); then
        "${dc[@]}" up -d --wait --wait-timeout 80 --no-build --no-deps --force-recreate desk >/dev/null 2>&1 || {
           echo DESK_ROLLBACK_REQUIRES_ATTENTION; exit "$ret";
        }
      fi
      echo DESK_UPDATE_ROLLED_BACK
   fi
   exit "$ret"
}
trap recover EXIT
for f in "${files[@]}"; do
  [[ ! -L "$base/desk/$f" ]]
  if [[ -f "$base/desk/$f" ]]; then cp -a "$base/desk/$f" "$backup/source/$f"; fi
done
# Payload is fixed, checked-in files only. The runner appends this function invocation.
receive_payload() {
   base64 -d > "$backup/content.tar"
   python3 - "$backup/content.tar" "$backup/new" <<'PY'
import os,sys,tarfile
from pathlib import Path
src,dest=sys.argv[1:]
allowed={"api.py","alpaca_market.py","market.py","regional_equities.json"}
with tarfile.open(src,mode="r:") as ar:
    members=ar.getmembers()
    if len(members)!=4 or {f.name for f in members}!=allowed:
        raise ValueError("unexpected deployment file")
    for f in members:
        if not f.isfile() or not 1<=f.size<=150000: raise ValueError("unexpected deployment object")
        (Path(dest)/f.name).write_bytes(ar.extractfile(f).read())
PY
}
deploy() {
   echo DESK_PREFLIGHT_OK
   changed=1
   for f in "${files[@]}"; do install -m 644 "$backup/new/$f" "$base/desk/$f"; done
   "${dc[@]}" build --quiet desk >"$backup/build.log" 2>&1 || { echo DESK_IMAGE_BUILD_FAILED; return 1; }
   "${dc[@]}" run --rm --no-deps -T --interactive=false --entrypoint python desk -c \
     'from desk.api import REGIONAL_ITEMS, market; assert len(REGIONAL_ITEMS)==300; assert "AAPL" in market.SYMBOLS' </dev/null >"$backup/import.log" 2>&1 || {
        echo DESK_IMAGE_IMPORT_FAILED; return 1;
   }
   recreating=1
   "${dc[@]}" up -d --wait --wait-timeout 120 --no-build --no-deps --force-recreate desk >"$backup/start.log" 2>&1 || {
      echo DESK_SERVICE_START_FAILED; return 1;
   }
   python3 - "$DESK_SECRETS_DIR/desk_token" <<'PY'
import collections,json,sys,time
from pathlib import Path
from urllib.request import build_opener,ProxyHandler,Request
from urllib.error import HTTPError
op=build_opener(ProxyHandler({}))
origin="http://127.0.0.1:8894"
headers={"Authorization":"Bearer "+Path(sys.argv[1]).read_text().strip()}
def read(path,auth=True):
    return json.load(op.open(Request(origin+path,headers=headers if auth else {}),timeout=14))
try:
    read("/v1/desk/tick?symbol=BTC-USD",False)
    raise RuntimeError("anonymous tick")
except HTTPError as err:
    assert err.code==401
for i in range(10):
    s=read("/v1/desk/state")
    if s["health"]["worker"]: break
    time.sleep(2)
else: raise RuntimeError("worker unavailable")
assert s["mode"] in ("observe","paper") and s["live_available"] is False
assert s["push"]["enabled"] and s["health"]["db"] and s["health"]["queue"] and s["market_tick"]
assert len(s["agents"])==6
assert collections.Counter(i["region"] for i in s["instruments"] if i.get("rank"))=={"usa":100,"europe":100,"asia":100}
assert any(i["symbol"]=="URTH" and i["available"] and i["asset_class"]=="etf" for i in s["instruments"])
assert any(i["symbol"]=="EUNL:XETR" and i["currency"]=="EUR" and not i["available"] for i in s["instruments"])
print("DESK_WORLD_ETFS_VERIFIED")
try:
    urth=read("/v1/desk/tick?symbol=URTH")
    assert urth["verified"] and urth["symbol"]=="URTH" and urth["source"]=="Alpaca Basic · IEX"
    print("DESK_URTH_IEX_QUOTE_VERIFIED")
except HTTPError as err:
    assert err.code==503
    print("DESK_URTH_IEX_QUOTE_UNAVAILABLE")
print("DESK_RUNNING" if s["running"] else "DESK_PAUSED_BY_SAVED_STATE")
print("DESK_US_IEX_CONFIGURED" if any(i.get("available") and i.get("rank") and i["region"]=="usa" for i in s["instruments"]) else "DESK_US_IEX_NOT_CONFIGURED")
try:
    q=read("/v1/desk/tick?symbol=BTC-USD")
    assert q["verified"] and q["symbol"]=="BTC-USD" and q["price"]>0
    print("DESK_KRAKEN_FRESH" if q.get("price_status")=="live_single_venue" else "DESK_KRAKEN_LAST_PRINT")
except HTTPError as err:
    assert err.code==503
    print("DESK_KRAKEN_TEMPORARILY_UNAVAILABLE")
PY
   [[ "$("${dc[@]}" ps -q db)" == "$db" && "$("${dc[@]}" ps -q queue)" == "$queue" ]]
   [[ "$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)" == "$gw" ]]
   systemctl is-active --quiet westbahn-booking.timer
   echo EXISTING_AGENT_AND_WESTBAHN_UNCHANGED
}
