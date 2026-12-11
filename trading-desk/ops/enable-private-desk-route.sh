#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
tmp=$(mktemp -d)
changed=0
mnt=/trading-desk
target=http://127.0.0.1:8894
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ "$rc" -ne 0 && "$changed" == 1 ]]; then
    if tailscale serve --https=443 --set-path="$mnt" off > /dev/null 2>&1 &&
       tailscale serve status --json > "$tmp/restored.json" &&
       python3 -c 'import json,sys; assert json.load(open(sys.argv[1]))==json.load(open(sys.argv[2]))' "$tmp/before.json" "$tmp/restored.json"; then
      echo DESK_ROUTE_ROLLED_BACK
    else
      echo DESK_ROUTE_RESTORE_UNVERIFIED
    fi
  fi
  rm -rf -- "$tmp"
  exit "$rc"
}
trap cleanup EXIT
tailscale status --json > "$tmp/status.json"
tailscale serve status --json > "$tmp/before.json"
python3 - "$tmp" <<'PY'
import ipaddress,json,re,sys
from pathlib import Path
p=Path(sys.argv[1]); s=json.loads((p/'status.json').read_text()); cfg=json.loads((p/'before.json').read_text())
x=s['Self']; host=x['DNSName'].rstrip('.')
assert s['BackendState']=='Running' and re.fullmatch(r'[a-z0-9-]+[.][a-z0-9-]+[.]ts[.]net',host)
k=host+':443'; assert cfg.get('TCP',{}).get('443',{}).get('HTTPS') is True
handlers=cfg.get('Web',{}).get(k,{}).get('Handlers',{})
assert '/' in handlers and not cfg.get('AllowFunnel',{}).get(k,False)
assert not cfg.get('Foreground')
for route in handlers:
    assert not (route.startswith('/trading-desk/') or route=='/trading-desk'), 'Conflicting route, do not overwrite'
ip=next(i for i in x['TailscaleIPs'] if ipaddress.ip_address(i).version==4)
(p/'host').write_text(host); (p/'ip').write_text(ip)
PY
host=$(cat "$tmp/host")
ip=$(cat "$tmp/ip")
gw=$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)
[[ "$gw" == *:running ]] && systemctl is-active --quiet westbahn-booking.timer
root_status=$(curl --noproxy '*' -sS --max-time 12 --resolve "$host:443:$ip" -o /dev/null -w '%{http_code}' "https://$host/")
[[ "$root_status" == 2* || "$root_status" == 4* ]]
echo DESK_ROUTE_PREFLIGHT_OK
changed=1
tailscale serve --bg --https=443 --set-path="$mnt" "$target" > /dev/null 2>&1
tailscale serve status --json > "$tmp/after.json"
python3 - "$tmp" <<'PY'
import json,sys
from pathlib import Path
p=Path(sys.argv[1]); a=json.loads((p/'before.json').read_text()); b=json.loads((p/'after.json').read_text())
k=(p/'host').read_text()+':443'; handlers=b['Web'][k]['Handlers']
key=next((x for x in ('/trading-desk','/trading-desk/') if x in handlers),None)
assert key
assert handlers.pop(key)=={'Proxy':'http://127.0.0.1:8894'}
assert a==b, 'Other serve configuration changed'
PY
echo DESK_ROUTE_PRIVATE_CONFIG_VERIFIED
post_status=$(curl --noproxy '*' -sS --max-time 12 --resolve "$host:443:$ip" -o /dev/null -w '%{http_code}' "https://$host/")
[[ "$post_status" == "$root_status" ]]
python3 - "$host" "$ip" <<'PY'
from pathlib import Path
import json,re,subprocess,sys
host,ip=sys.argv[1:]
url=f"https://{host}/trading-desk/v1/desk/state"
base=['curl','--noproxy','*','--max-time','12','-sS','--resolve',f'{host}:443:{ip}']
status=subprocess.check_output(base+['-o','/dev/null','-w','%{http_code}',url],text=True)
assert status in ('401','403'), status
token=Path('/opt/agentzentrale-desk-v2/secrets/desk_token').read_text().strip()
assert re.fullmatch(r'[A-Za-z0-9._~+/-]+={0,2}',token)
output=subprocess.check_output(base+['--fail','-H','@-',url],input=f'Authorization: Bearer {token}\n',text=True)
d=json.loads(output); assert d['push']['enabled'] is True and d['running'] is False
PY
echo DESK_ROUTE_HTTPS_AUTH_VERIFIED
[[ "$(docker inspect -f '{{.Id}}:{{.State.Status}}' agentzentrale-agentzentrale-1)" == "$gw" ]]
systemctl is-active --quiet westbahn-booking.timer
echo EXISTING_AGENT_AND_WESTBAHN_UNCHANGED
changed=0
