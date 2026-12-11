#!/usr/bin/env bash
# Replace only the reader behind the existing private path. Keep the old reader available until the new one is verified.
set +x
set -euo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
[[ "$(id -u)" == 0 ]]
old_base=/opt/agentzentrale-trading-desk
old_name=agentzentrale-trading-desk-readonly
base=/opt/agentzentrale-trading-desk-watchlist
name=agentzentrale-trading-desk-watchlist
gateway=agentzentrale-agentzentrale-1
route=/market/desk
old_target=http://127.0.0.1:8798
target=http://127.0.0.1:8799
source_dir="${1:?}"
created=0; routed=0; success=0; container=0
tmp="$(mktemp -d)"
cleanup(){
  local status=$?
  trap - EXIT
  if [[ "$success" == 0 ]]; then
    if [[ "$routed" == 1 ]]; then
      if tailscale serve status --json 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); assert any(v.get("Handlers",{}).get("/market/desk",{}).get("Proxy")=="http://127.0.0.1:8799" for v in d.get("Web",{}).values())' 2>/dev/null; then
        tailscale serve --bg --https=443 --set-path=/market/desk "$old_target" >"$tmp/remove-route" 2>&1 ||
          echo MANUAL_ROLLBACK_ROUTE_REQUIRED
      fi
    fi
    if [[ "$container" == 1 ]]; then docker rm -f "$name" >/dev/null 2>&1 || echo MANUAL_ROLLBACK_WORKER_REQUIRED; fi
    if [[ "$created" == 1 ]]; then chown root:root "$base/state" 2>/dev/null || true; echo STAGED_FILES_NOT_ENABLED; fi
  fi
  rm -rf -- "$tmp"
  exit "$status"
}
trap cleanup EXIT
die(){ printf '%s\n' "$1"; exit 1; }
[[ ! -e "$base" && ! -L "$base" ]] || die ABORT_EXISTING_DESK_FILES
if docker inspect "$name" >/dev/null 2>&1; then die ABORT_EXISTING_DESK_CONTAINER; fi
systemctl is-active --quiet westbahn-booking.timer || die ABORT_WESTBAHN_TIMER_NOT_ACTIVE
systemctl is-active --quiet tailscaled || die ABORT_TAILSCALE_NOT_ACTIVE
[[ "$(docker inspect -f '{{.State.Status}}' "$gateway")" == running ]] || die ABORT_GATEWAY_NOT_RUNNING
[[ "$(docker inspect -f '{{.State.Status}}' "$old_name")" == running ]] || die ABORT_OLD_READER_NOT_RUNNING
[[ -f "$old_base/state/desk.json" ]] || die ABORT_OLD_STATE_MISSING
[[ "$(awk '/^MemAvailable:/{print $2}' /proc/meminfo)" -ge 524288 ]] || die ABORT_MEMORY_LIMIT
[[ "$(df -Pk /opt | awk 'END{print $4}')" -ge 262144 ]] || die ABORT_DISK_LIMIT
gateway_id="$(docker inspect -f '{{.Id}}' "$gateway")"
image="$(docker inspect -f '{{.Image}}' "$gateway")"
[[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]] || die ABORT_GATEWAY_IMAGE_UNKNOWN
docker image inspect "$image" >/dev/null || die ABORT_LOCAL_IMAGE_MISSING
[[ "$(curl -s --max-time 6 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/health)" == 401 ]] || die ABORT_LOCAL_GATEWAY_NOT_PROTECTED
if ss -ltn | awk '{print $4}' | grep -Eq ':8799$'; then die ABORT_PORT_OCCUPIED; fi
tailscale serve status --json >"$tmp/before"
host="$(python3 - "$tmp/before" <<'PY'
import json,re,sys
d=json.load(open(sys.argv[1]))
assert not any(d.get('AllowFunnel',{}).values())
web=d.get('Web',{})
assert len(web)==1
host,entry=next(iter(web.items()))
assert re.fullmatch(r'[a-z0-9.-]+\.ts\.net:443',host)
handlers=entry['Handlers']
assert handlers.get('/market/desk',{}).get('Proxy')=='http://127.0.0.1:8798'
assert handlers['/'].get('Proxy') in ('http://127.0.0.1:8787','http://localhost:8787')
print(host.removesuffix(':443'))
PY
)" || die ABORT_UNKNOWN_TAILSCALE_LAYOUT
[[ "$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' "https://$host/health")" == 401 ]] || die ABORT_PRIVATE_GATEWAY_NOT_PROTECTED

mkdir -m 0755 "$base"; created=1
install -d -m 0755 "$base/code" "$base/code/src" "$base/code/src/core" "$base/code/server"
install -d -m 0700 -o 1000 -g 1000 "$base/state"
install -m 0600 -o 1000 -g 1000 "$old_base/state/desk.json" "$base/state/desk.json"
cp "$base/state/desk.json" "$tmp/old-state"
printf '%s\n' '{"type":"module","private":true}' >"$base/code/package.json"
chmod 0644 "$base/code/package.json"
for f in src/core/market.js src/core/trading-desk.js server/trading-desk-monitor.mjs server/trading-desk-sidecar.mjs server/vienna-watchlist.mjs; do
  install -m 0644 "$source_dir/$f" "$base/code/$f"
done
docker run --pull=never -d --name "$name" --network host --init --read-only --user 1000:1000 \
  --cap-drop ALL --security-opt no-new-privileges --pids-limit 40 --memory 256m --memory-swap 256m --cpus .25 \
  --log-opt max-size=1m --log-opt max-file=2 --workdir /work \
  --mount "type=bind,src=$base/code,dst=/work,readonly" --mount "type=bind,src=$base/state,dst=/desk-state" \
  --env DOT_MARKET_GATEWAY=http://127.0.0.1:8787 --env MARKET_DESK_STATE=/desk-state/desk.json \
  --entrypoint node "$image" /work/server/trading-desk-sidecar.mjs >"$tmp/container"
container=1
for i in $(seq 1 36); do
  if [[ -s "$base/state/desk.json" ]] && ! cmp -s "$tmp/old-state" "$base/state/desk.json" && [[ "$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' "$target/market/desk")" == 401 ]]; then break; fi
  [[ "$(docker inspect -f '{{.State.Running}}' "$name")" == true ]] || die ABORT_WORKER_EXIT
  sleep 3
done
[[ -s "$base/state/desk.json" ]] || die ABORT_NO_MONITOR_RESULT
python3 - "$base/state/desk.json" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
assert len(d['desks'])==4 and all(len(x['roles'])==6 for x in d['desks'])
assert d['report']['rows'] or d['report']['news']
w=d.get('watchlist') or {}
assert not w.get('down')
stocks=sum(1 for r in w.get('rows',[]) if r['kind']=='stock' and not r['stale'])
etfs=sum(1 for r in w.get('rows',[]) if r['kind']=='etf' and not r['stale'])
assert stocks>=75 and etfs>=100, 'Incomplete sources'
print('STOCKS='+str(stocks))
print('ETFS='+str(etfs))
print('FIRST_SCAN_CONFIRMED')
print('MARKET_ROWS='+str(len(d['report']['rows'])))
print('NEWS_ITEMS='+str(len(d['report']['news'])))
print('MISSING_FEEDS='+str(len(d['report']['unavailable'])))
PY
# Make a fresh policy check immediately before a single path addition. Never reset Serve.
tailscale serve status --json >"$tmp/recheck"
cmp -s "$tmp/before" "$tmp/recheck" || die ABORT_ROUTE_CHANGED_DURING_STAGE
routed=1
tailscale serve --bg --https=443 --set-path="$route" "$target" >"$tmp/serve" 2>&1 || die ABORT_ROUTE_INSTALL_FAILED
tailscale serve status --json >"$tmp/after"
python3 - "$tmp/before" "$tmp/after" "$host" <<'PY'
import json,sys
b,a=map(lambda p:json.load(open(p)),sys.argv[1:3])
h=sys.argv[3]+':443'
entry=a['Web'][h]['Handlers']['/market/desk']
assert entry.get('Proxy')=='http://127.0.0.1:8799'
entry['Proxy']='http://127.0.0.1:8798'
assert a==b, 'Unexpected Serve changes'
PY
[[ "$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' "https://$host/health")" == 401 ]] || die ABORT_GATEWAY_PROBE_AFTER
[[ "$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' "https://$host/market/desk")" == 401 ]] || die ABORT_ROUTE_NOT_PROTECTED
# Use existing live credential only on the host. It is never printed, put in argv, or copied off-host.
docker exec "$gateway" node -e 'const t=process.env.AGENTZENTRALE_ACCESS_TOKEN;if(!t||t.length<24)process.exit(1);process.stdout.write(t)' |
  python3 -c 'import json,sys,urllib.request; t=sys.stdin.read(); assert len(t)>=24; r=urllib.request.Request(sys.argv[1],headers={"Authorization":"Bearer "+t}); d=json.load(urllib.request.urlopen(r,timeout=10)); assert d["checkedAt"] and len(d["desks"])==4 and len(d["watchlist"]["rows"])>=175; print("PRIVATE_AUTHENTICATED_SNAPSHOT_OK")' \
   "https://$host/market/desk" 2>"$tmp/auth" || die ABORT_AUTHENTICATED_ROUTE
systemctl is-active --quiet westbahn-booking.timer || die ABORT_WESTBAHN_TIMER_AFTER
[[ "$(docker inspect -f '{{.Id}}' "$gateway")" == "$gateway_id" ]] || die ABORT_GATEWAY_CHANGED
docker update --restart unless-stopped "$name" >"$tmp/restart"
success=1
if docker stop -t 7 "$old_name" >"$tmp/old-stop" 2>&1; then
  echo OLD_READER_STOPPED
else
  echo OLD_READER_STOP_UNCONFIRMED
fi
echo WATCHLIST_RUNNING_PRIVATE
echo EXISTING_GATEWAY_AND_WESTBAHN_UNCHANGED
