#!/usr/bin/env bash
# Existing encrypted local storage only. No restarts, credential output, or cloud resource writes.
set -Eeuo pipefail
export LC_ALL=C
umask 077
D=/opt/agentzentrale
N=/opt/agentzentrale-n8n
W="$D/westbahn-stable"
A=/var/lib/docker/volumes/agentzentrale_agent-data/_data
V=/var/lib/docker/volumes/agentzentrale_n8n_data/_data
P=/etc/agentzentrale/backup-passphrase
B=/var/backups/agentzentrale-recovery
die(){ printf 'OWNER_BACKUP_FAILED: %s\n' "$*"; exit 1; }
[[ -f "$P" && -s "$P" && ! -L "$P" && $(stat -c '%u:%a' "$P") == 0:600 ]] || die 'existing backup encryption password not usable'
for x in "$D" "$N" "$W" "$A" "$V"; do [[ -d "$x" && ! -L "$x" ]] || die 'expected service state location missing'; done
[[ -f "$V/database.sqlite" && ! -L "$V/database.sqlite" ]] || die 'expected n8n SQLite state absent'
for f in confirmed_reservations.json pending_reservations.json booking_config.json auto_book.lock; do [[ -f "$W/$f" && ! -L "$W/$f" ]] || die 'expected WESTbahn state absent'; done
available=$(df -B1 --output=avail /var/backups | tail -1)
size=$(du -bsx "$D" "$N" "$A" "$V" /etc | awk '{n+=$1}END{printf "%.0f",n}')
(( size>0 && size<4*1024*1024*1024 && available>size*2+2*1024*1024*1024 )) || die 'backup exceeds safe size or free space'
upcoming=$(systemctl show westbahn-booking.timer -p NextElapseUSecRealtime --value)
then=$(date -d "$upcoming" +%s) || die 'next booking uncertain'
(( then-$(date +%s)>600 )) || die 'booking window too close'
idle(){ local unit state; for unit in westbahn-booking.service westbahn-recovery.service; do
 state=$(systemctl show "$unit" -p ActiveState --value)
 [[ "$state" == inactive || "$state" == failed ]] || return 1
done; }
idle || die 'booking or recovery active'
[[ ! -L "$B" ]] || die 'unsafe backup output'
install -d -m700 "$B"
[[ $(stat -c '%u:%a' "$B") == 0:700 ]] || die 'unsafe backup directory permissions'
exec 8>"$B/.owner-backup.lock"; flock -n 8 || die 'backup busy'
exec 9<>"$W/auto_book.lock"; flock -n 9 || die 'booking busy'
idle || die 'booking changed'
tmp=$(mktemp -d "$B/.pending.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/checkpoint"
# Use the SQLite backup interface instead of copying a live database or WAL.
timeout 35 nice -n 10 python3 - "$V/database.sqlite" "$tmp/checkpoint/n8n-database.sqlite" <<'PYDB' || die 'consistent n8n DB snapshot failed'
import sqlite3,sys
source,dest=sys.argv[1:]
with sqlite3.connect('file:'+source+'?mode=ro',uri=True) as a, sqlite3.connect(dest) as b:
    a.backup(b,pages=100,sleep=.1)
    if b.execute('PRAGMA quick_check').fetchone()!=('ok',): raise RuntimeError('SQLite quick_check failed')
PYDB
# Abort rather than copy another live SQLite data file without its own online snapshot.
if find "$A" -type f \( -name '*.sqlite' -o -name '*.sqlite3' -o -name '*.db' \) -not -path '*/Default/*' -print -quit | grep -q .; then die 'additional application database needs a consistent export'; fi
timeout 15 docker inspect --format '{{.Name}} {{.Config.Image}} {{.Image}}' agentzentrale-agentzentrale-1 agentzentrale-n8n >"$tmp/checkpoint/docker-images.txt"
systemctl list-unit-files --type=service,timer --no-pager | grep -Ei 'agentzentrale|westbahn' >"$tmp/checkpoint/systemd-unit-inventory.txt"
dpkg-query -W -f='${Package}\t${Version}\n' >"$tmp/checkpoint/packages.tsv"
cat > "$tmp/checkpoint/scope.txt" <<'TXT'
Application and configuration archive. Not a boot/block or OCI tenancy snapshot.
n8n online SQLite snapshot: checkpoint/n8n-database.sqlite; restore to original database.sqlite with services stopped; do not restore obsolete WAL/SHM.
Backup decryption key is not included. Recover credentials only on an isolated host, with WESTbahn timers disabled until reconciliation.
Browsers can need fresh authentication after migration. Local checksum and tar verification do not prove a full service restore.
TXT
stamp=$(date -u +%Y%m%dT%H%M%SZ); name="owner-$stamp.tar.gz.gpg"
test ! -e "$B/$name"
# Exclude encryption password and recursive backup folders; never create a plaintext tar file.
if ! timeout 125 nice -n 10 tar --format=pax --numeric-owner --xattrs --acls --one-file-system \
  --exclude='etc/agentzentrale/backup-passphrase' \
  --exclude='opt/agentzentrale/security/backups' \
  --exclude='opt/agentzentrale/westbahn-stable/auto_book.lock' \
  --exclude='var/lib/docker/volumes/agentzentrale_n8n_data/_data/database.sqlite*' \
  --exclude='*/SingletonSocket' --exclude='*/SingletonLock' --exclude='*/SingletonCookie' \
  --exclude='*/Cache' --exclude='*/Code Cache' --exclude='*/GPUCache' \
  -C / -cf - "${D#/}" "${N#/}" "${A#/}" "${V#/}" etc -C "$tmp" checkpoint 2>"$tmp/tar.err" |
 timeout 125 nice -n 10 gzip -1 |
 timeout 125 gpg --batch --no-options --pinentry-mode loopback --passphrase-file "$P" --symmetric --cipher-algo AES256 --compress-algo none --output "$tmp/$name"; then
 if grep -Fq 'file changed as we read it' "$tmp/tar.err"; then die 'live files changed during archive; no new archive published'; fi
 die 'archive or encryption failed; no new archive published'
fi
flock -u 9
timeout 90 gpg --batch --no-options --pinentry-mode loopback --passphrase-file "$P" --decrypt "$tmp/$name" 2>/dev/null | tar -tzf - >"$tmp/list" || die 'encrypted archive read-back failed'
for f in checkpoint/n8n-database.sqlite "${W#/}/confirmed_reservations.json" "${W#/}/booking_config.json" "${A#/}/"; do
 grep -qxF "$f" "$tmp/list" || die 'expected restore member missing'
done
if grep -qxF 'etc/agentzentrale/backup-passphrase' "$tmp/list"; then die 'password exclusion failed'; fi
(cd "$tmp"; sha256sum "$name" >"$name.sha256"; sha256sum -c "$name.sha256" >/dev/null)
mv -T -- "$tmp/$name.sha256" "$B/$name.sha256"
mv -T -- "$tmp/$name" "$B/$name"
printf 'OWNER_BACKUP_CREATED %s bytes=%s SHA256=' "$name" "$(stat -c %s "$B/$name")"; cut -d' ' -f1 "$B/$name.sha256"
printf 'Encrypted archive was decrypted and recovery contents verified; n8n DB quick-check passed. Local copy only.\n'
