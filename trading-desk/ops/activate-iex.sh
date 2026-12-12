#!/usr/bin/env bash
# Only this isolated read-only market-data service is modified.
set +x
set -euo pipefail
umask 077
root=/opt/agentzentrale-desk-v2
base="$root/code"
compose="$base/compose.oracle-fcm.yaml"
export DESK_SECRETS_DIR="$root/secrets"
src=/home/ubuntu/.agentzentrale-iex-upload.json
dc=(docker compose --project-name agentzentrale-desk-v2-fcm --project-directory "$base" -f "$compose")
exec 9>/run/lock/agentzentrale-desk-market-update
flock -n 9
[[ -f "$compose" && ! -L "$compose" && -d "$DESK_SECRETS_DIR" && ! -L "$DESK_SECRETS_DIR" ]]
gw="$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)"
[[ "$gw" == *:running ]] && systemctl is-active --quiet westbahn-booking.timer
desk="$("${dc[@]}" ps -q desk)"; db="$("${dc[@]}" ps -q db)"; queue="$("${dc[@]}" ps -q queue)"
[[ -n "$desk" && -n "$db" && -n "$queue" ]]
[[ -f "$src" && ! -L "$src" ]] || { echo IEX_UPLOAD_NOT_READY; exit 1; }
scratch="$(mktemp -d "$root/iex.XXXXXX")"
cp -a "$compose" "$scratch/old-compose"
changes=0
recreating=0
recover() {
   local rc=$?
   trap - EXIT
   if (( rc != 0 && changes )); then
      cp -a -- "$scratch/old-compose" "$compose"
      if (( recreating )); then
         "${dc[@]}" up -d --wait --wait-timeout 80 --no-build --no-deps --force-recreate desk >"$scratch/recover.log" 2>&1 || {
             echo IEX_ROLLBACK_REQUIRES_ATTENTION; exit "$rc";
         }
      fi
      rm -f -- "$DESK_SECRETS_DIR/alpaca-paper-key-id" "$DESK_SECRETS_DIR/alpaca-paper-secret"
      echo IEX_CHANGE_ROLLED_BACK
   fi
   exit "$rc"
}
trap recover EXIT
for s in alpaca-paper-key-id alpaca-paper-secret; do
  [[ ! -e "$DESK_SECRETS_DIR/$s" && ! -L "$DESK_SECRETS_DIR/$s" ]] || { echo IEX_ALREADY_CONFIGURED; exit 1; }
done
changes=1
python3 - "$src" "$compose" "$DESK_SECRETS_DIR" <<'PY'
import json,os,pwd,re,stat,sys
from datetime import datetime,timezone
from pathlib import Path
from urllib.request import build_opener,ProxyHandler,HTTPRedirectHandler,Request
from urllib.error import HTTPError,URLError

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
def stop(code):
    print(code,flush=True)
    raise SystemExit(1)
src,compose,private=map(Path,sys.argv[1:])
try:
    with os.fdopen(os.open(src,os.O_NOFOLLOW|os.O_NONBLOCK|os.O_RDONLY)) as f:
        info=os.fstat(f.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid!=pwd.getpwnam('ubuntu').pw_uid or
            info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600 or info.st_size>2048): stop("IEX_UPLOAD_UNSAFE")
        payload=json.loads(f.read(2049))
    k,s=payload["key_id"],payload["secret"]
    if not all(isinstance(v,str) and re.fullmatch(r"[!-~]{8,512}",v) for v in (k,s)): stop("IEX_UPLOAD_INVALID")
except (OSError,ValueError,TypeError,KeyError): stop("IEX_UPLOAD_INVALID")
op=build_opener(ProxyHandler({}),NoRedirect())
hdr={"APCA-API-KEY-ID":k,"APCA-API-SECRET-KEY":s,"Accept":"application/json"}
try:
    with op.open(Request("https://paper-api.alpaca.markets/v2/clock",headers=hdr),timeout=10) as f:
        clock=json.load(f)
    if type(clock.get("is_open")) is not bool: stop("IEX_PAPER_CLOCK_INVALID")
    with op.open(Request("https://data.alpaca.markets/v2/stocks/trades/latest?symbols=AAPL,MSFT,SPY&feed=iex",headers=hdr),timeout=10) as f:
        trades=json.load(f)["trades"]
    if not all(isinstance(trades[t]["p"],(int,float)) and trades[t]["p"]>0 and trades[t]["t"] for t in ("AAPL","MSFT","SPY")):
        stop("IEX_SAMPLE_INVALID")
except HTTPError as e:
    stop("IEX_PAPER_OR_DATA_AUTH_REJECTED" if e.code in (401,403) else "IEX_PROVIDER_HTTP_ERROR")
except (URLError,TimeoutError,KeyError,ValueError,TypeError): stop("IEX_PROVIDER_UNREACHABLE")
base=compose.read_text()
needle="    secrets: [desk_db_password, desk_token, desk_audit_key, desk_fcm_account]"
if "DESK_ALPACA_" in base or base.count(needle)!=1 or not base.endswith("\n"):
    stop("IEX_COMPOSE_PATTERN_NOT_MATCHED")
cfg=base.replace(needle,
  '      DESK_ALPACA_IEX_ENABLED: "1"\n'
  '      DESK_ALPACA_KEY_ID_FILE: /run/secrets/desk_alpaca_key\n'
  '      DESK_ALPACA_SECRET_KEY_FILE: /run/secrets/desk_alpaca_secret\n'
  '    secrets: [desk_db_password, desk_token, desk_audit_key, desk_fcm_account, desk_alpaca_key, desk_alpaca_secret]')
cfg+='  desk_alpaca_key:\n    file: ${DESK_SECRETS_DIR:?Use private Desk secrets}/alpaca-paper-key-id\n'
cfg+='  desk_alpaca_secret:\n    file: ${DESK_SECRETS_DIR:?Use private Desk secrets}/alpaca-paper-secret\n'
for name,value in (('alpaca-paper-key-id',k),('alpaca-paper-secret',s)):
    with os.fdopen(os.open(private/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o400),"w") as f:
        os.fchown(f.fileno(),10001,10001)
        f.write(value)
        f.flush()
        os.fsync(f.fileno())
temp=compose.with_suffix(".iex.new")
with os.fdopen(os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),"w") as f: f.write(cfg)
temp.replace(compose)
print("IEX_PAPER_AUTH_AND_SAMPLE_VERIFIED")
PY
"${dc[@]}" config --quiet >"$scratch/check.log" 2>&1 || { echo IEX_COMPOSE_INVALID; exit 1; }
recreating=1
"${dc[@]}" up -d --wait --wait-timeout 100 --no-build --no-deps --force-recreate desk >"$scratch/start.log" 2>&1 || {
    echo IEX_DESK_RESTART_FAILED; exit 1;
}
python3 - "$DESK_SECRETS_DIR/desk_token" <<'PY'
import json,sys,time
from pathlib import Path
from urllib.request import build_opener,ProxyHandler,Request
def run():
  hdr={"Authorization":"Bearer "+Path(sys.argv[1]).read_text().strip()}
  op=build_opener(ProxyHandler({}))
  def read(path):
    return json.load(op.open(Request("http://127.0.0.1:8894"+path,headers=hdr),timeout=16))
  for i in range(10):
    s=read("/v1/desk/state")
    if s["health"]["worker"]: break
    time.sleep(2)
  assert s["health"]["worker"] and s["health"]["queue"] and s["push"]["enabled"] and s["live_available"] is False
  assert sum(i.get("available") and i.get("region")=="usa" and bool(i.get("rank")) for i in s["instruments"])==100
  for sym in ("AAPL","MSFT","SPY"):
    q=read("/v1/desk/tick?symbol="+sym)
    assert q["source"]=="Alpaca Basic · IEX" and q["symbol"]==sym and q["verified"]
  return q["market_open"]
try: opened=run()
except Exception:
  print("IEX_DESK_VERIFICATION_FAILED")
  raise SystemExit(1)
print("IEX_DESK_100_US_SYMBOLS_ENABLED")
print("IEX_US_MARKET_OPEN" if opened else "IEX_US_MARKET_CLOSED")
PY
[[ "$("${dc[@]}" ps -q db)" == "$db" && "$("${dc[@]}" ps -q queue)" == "$queue" ]]
[[ "$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)" == "$gw" ]]
systemctl is-active --quiet westbahn-booking.timer
echo EXISTING_AGENT_AND_WESTBAHN_UNCHANGED
rm -f -- "$src"
echo IEX_UPLOAD_REMOVED
