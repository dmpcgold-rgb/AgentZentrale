#!/usr/bin/env bash
(
set -u
export LC_ALL=C
printf 'Checked UTC: '; date -u +%FT%TZ
printf 'backup unit: '; systemctl show agentzentrale-backup.service --no-pager -p LoadState -p ActiveState -p Result -p ExecMainStatus -p ExecMainExitTimestamp --value | paste -sd ',' -
printf 'backup script: '; systemctl show agentzentrale-backup.service --no-pager -p ExecStart --value | grep -oE '/opt/agentzentrale/[-_.a-zA-Z0-9/]+[.]sh' | head -1
journalctl -u agentzentrale-backup.service -n 40 --no-pager -o cat 2>/dev/null | awk '
  BEGIN{IGNORECASE=1}
  /failed|error|skipped|missing|successful|backup_created|done|already running|not idle/ {print substr($0,1,160)}
' | tail -15
for p in /etc/agentzentrale/backup-passphrase /opt/agentzentrale/security/backup-recipient.txt; do
 if test -s "$p"; then printf '%s: ' "${p##*/}"; stat -c '%u:%a' "$p"; fi
done
if test -f /opt/agentzentrale/scripts/backup-agentzentrale.sh; then
 echo 'Legacy backup implementation present'
 grep -qE 'passphrase-file' /opt/agentzentrale/scripts/backup-agentzentrale.sh && echo 'Uses password file'
 grep -qE 'gpg.*decrypt|--decrypt' /opt/agentzentrale/scripts/backup-agentzentrale.sh && echo 'Includes decrypt verification'
 grep -qE '(^|[;&[:space:]])(find.+-delete|rm.+|docker stop|docker compose.+stop)' /opt/agentzentrale/scripts/backup-agentzentrale.sh && echo 'In-place cleanup/change exists, inspect before manual run'
fi
du -shx /opt/agentzentrale /etc /var/backups/agentzentrale 2>/dev/null || true
# Print mount destinations; resolve path-location class privately.
docker ps --format '{{.Names}}' 2>/dev/null | grep -E '^agentzentrale-' | while IFS= read -r n; do
 docker inspect --format '{{range .Mounts}}{{println .Type .Source .Destination}}{{end}}' "$n" | awk 'NF>=3{print $1, $2, $3}'
done
printf 'Boot livepatch/unattended upgrades (if installed): '; systemctl is-active unattended-upgrades.service 2>/dev/null || true
printf 'Firewall filter summary: '; if command -v nft >/dev/null; then timeout 5 nft list ruleset 2>/dev/null | awk '/hook input/{print $0}'; fi
)
set -Eeuo pipefail
umask 077
script=/usr/local/sbin/agentzentrale-owner-monitor
unit=/etc/systemd/system/agentzentrale-owner-monitor
for p in "$script" "$unit.service" "$unit.timer"; do
 [[ ! -e "$p" && ! -L "$p" ]] || { echo 'Monitor path already exists; no files replaced'; exit 0; }
done
d=$(mktemp -d)
ok=0; installed=0
cleanup(){ if (( ! ok && installed )); then
 systemctl disable --now agentzentrale-owner-monitor.timer >/dev/null 2>&1 || true
 rm -f -- "$script" "$unit.service" "$unit.timer"
 systemctl daemon-reload || true
fi; rm -rf -- "$d"; }
trap cleanup EXIT
cat > "$d/agentzentrale-owner-monitor.service" <<'UNIT'
[Unit]
Description=Read-only AgentZentrale and WESTbahn owner health check
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/agentzentrale-owner-monitor
TimeoutStartSec=40s
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
UNIT
cat > "$d/agentzentrale-owner-monitor.timer" <<'UNIT'
[Unit]
Description=Check AgentZentrale, WESTbahn and backup freshness
[Timer]
OnCalendar=*-*-* *:07,22,37,52:00
Persistent=true
Unit=agentzentrale-owner-monitor.service
[Install]
WantedBy=timers.target
UNIT
cat > "$d/monitor.sh" <<'MONITOR_EOF'
#!/usr/bin/env bash
# Passive monitor: no restart, no booking, no remote calls, no port.
set -u
problems=()
if ! docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' agentzentrale-agentzentrale-1 2>/dev/null | grep -qx 'running healthy'; then problems+=(agentzentrale-unhealthy); fi
for u in agentzentrale-control.timer westbahn-booking.timer agentzentrale-backup.timer fail2ban.service; do
 systemctl is-active --quiet "$u" || problems+=("$u-inactive")
done
for u in agentzentrale-control.service westbahn-booking.service agentzentrale-backup.service; do
 r=$(systemctl show "$u" -p Result --value)
 [[ $r == success ]] || problems+=("$u-failed")
done
disk=$(df -P / | awk 'NR==2 {gsub(/%/,"",$5);print $5}')
if ! [[ "$disk" =~ ^[0-9]+$ ]] || (( disk>=85 )); then problems+=(root-disk-check); fi
if ! find /var/backups/agentzentrale /var/backups/agentzentrale-recovery /opt/agentzentrale/security/backups -maxdepth 1 -type f \( -name '*.age' -o -name '*.gpg' \) -mmin -4320 -printf x -quit 2>/dev/null | grep -q x; then
 problems+=(no-recent-encrypted-backup)
fi
if (( ${#problems[@]} )); then printf 'Owner monitor warning: %s\n' "${problems[*]}"; exit 1; fi
echo 'Owner monitor: all checked signals normal'
MONITOR_EOF
bash -n "$d/monitor.sh"
systemd-analyze calendar '*-*-* *:07,22,37,52:00' >/dev/null
installed=1
install -m750 "$d/monitor.sh" "$script"
install -m644 "$d/agentzentrale-owner-monitor.service" "$unit.service"
install -m644 "$d/agentzentrale-owner-monitor.timer" "$unit.timer"
systemctl daemon-reload
systemctl enable --now agentzentrale-owner-monitor.timer >/dev/null
systemctl is-enabled --quiet agentzentrale-owner-monitor.timer
systemctl is-active --quiet agentzentrale-owner-monitor.timer
ok=1
echo MONITOR_TIMER_ENABLED_ACTIVE
systemctl start agentzentrale-owner-monitor.service || true
journalctl -u agentzentrale-owner-monitor.service --no-pager -n 8 -o cat | grep -E '^Owner monitor'
