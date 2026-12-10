#!/usr/bin/env bash
# Read-only; no service starts, bookings, upgrades, cloud writes or data export.
set -u
export LC_ALL=C
printf 'Checked UTC: '; date -u +%FT%TZ
printf 'Kernel: '; uname -srmo
printf 'OS: '; grep '^PRETTY_NAME=' /etc/os-release
printf 'CPUs: '; nproc
awk '/^MemTotal:/{printf "RAM: %.1f GiB\n",$2/1048576}' /proc/meminfo
printf 'Disks (GiB shown by lsblk):\n'; lsblk -dno TYPE,SIZE | awk '$1=="disk"'
df -hP / /opt /var/lib/docker 2>/dev/null | awk 'NR==1 || !seen[$1]++'
curl -fsS --noproxy '*' --max-time 4 -H 'Authorization: Bearer Oracle' http://169.254.169.254/opc/v2/instance/ | python3 -c 'import json,sys; d=json.load(sys.stdin); k=("shape","shapeConfig","canonicalRegionName","region","timeCreated");print("OCI metadata:",json.dumps({a:d.get(a) for a in k}))' 2>/dev/null || echo 'OCI metadata unavailable'
printf 'OCI CLI/API account config: '; if command -v oci >/dev/null; then echo installed; else echo not-installed; fi
for item in /root/.oci/config /home/ubuntu/.oci/config; do test ! -s "$item" || echo 'OCI CLI profile present'; done
printf 'Services (load, active, sub, enabled, result):\n'
for u in docker.service agentzentrale-control.service agentzentrale-control.timer westbahn-booking.service westbahn-booking.timer   westbahn-recovery.timer agentzentrale-backup.timer oracle-backup.timer   caddy.service nginx.service ssh.service sshd.service ufw.service fail2ban.service; do
  printf '%s: ' "$u"
  systemctl show "$u" --no-pager -p LoadState -p ActiveState -p SubState -p UnitFileState -p Result --value | paste -sd ',' -
done
for u in westbahn-booking.timer agentzentrale-control.timer agentzentrale-backup.timer oracle-backup.timer; do
  printf '%s timestamps: ' "$u"
  systemctl show "$u" --no-pager -p LastTriggerUSec -p NextElapseUSecRealtime --value | paste -sd ',' -
done
for u in westbahn-booking.service agentzentrale-control.service; do
  printf '%s last result: ' "$u"
  systemctl show "$u" --no-pager -p Result -p ExecMainStatus -p ExecMainExitTimestamp --value | paste -sd ',' -
done
docker ps --format '{{.Names}} {{.Status}}' 2>/dev/null | grep -Ei 'agentzentrale|westbahn' || echo 'No matching running Docker container'
printf 'Listening ports and bound interfaces:\n'; ss -H -ltn | awk '{print $4}' | sort -u
if command -v sshd >/dev/null; then sshd -T 2>/dev/null | grep -E '^(passwordauthentication|permitrootlogin|kbdinteractiveauthentication|pubkeyauthentication) '; fi
if command -v ufw >/dev/null; then ufw status 2>/dev/null | sed -n '1p'; fi
for d in /opt/agentzentrale/security/backups /opt/agentzentrale/backups /var/backups/agentzentrale; do
 if [ -d "$d" ]; then
  printf 'Backup directory %s: ' "${d##*/}"; du -sh "$d" 2>/dev/null | cut -f1
  find "$d" -maxdepth 1 -type f \( -name '*.age' -o -name '*.gpg' \) -printf '%T@ %s\n' 2>/dev/null | sort -nr | head -3
 fi
done
if test -s /opt/agentzentrale/security/backup-recipient.txt; then echo 'Backup encryption recipient present'; else echo 'Backup encryption recipient absent'; fi
if command -v age >/dev/null; then echo 'age installed'; else echo 'age absent'; fi
if command -v gpg >/dev/null; then echo 'gpg installed'; else echo 'gpg absent'; fi
