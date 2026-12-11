"""Install an explicitly transferred FCM key on Oracle without logging its contents."""
import json
import os
import pwd
import re
import stat
from pathlib import Path
import tempfile

def halt(code):
    print(code, flush=True)
    raise SystemExit(1)

expected_email = "trading-desk-push@agentzentrale-trading-desk.iam.gserviceaccount.com"
owner = pwd.getpwnam("ubuntu")
source = Path(owner.pw_dir) / ".agentzentrale-fcm-upload.json"
secrets = Path("/opt/agentzentrale-desk-v2/secrets")
target = secrets / "fcm-service-account.json"
if os.geteuid() != 0:
    halt("DESK_FCM_IMPORT_REQUIRES_ROOT")
try:
    d = secrets.lstat()
    assert stat.S_ISDIR(d.st_mode) and d.st_uid == 0 and stat.S_IMODE(d.st_mode) == 0o700
except Exception:
    halt("DESK_FCM_IMPORT_TARGET_UNSAFE")
try:
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
except FileNotFoundError:
    halt("DESK_FCM_IMPORT_NOT_ARRIVED")
except OSError:
    halt("DESK_FCM_IMPORT_SOURCE_UNSAFE")
with os.fdopen(fd, "rb") as f:
    s = os.fstat(f.fileno())
    if not (stat.S_ISREG(s.st_mode) and s.st_uid == owner.pw_uid and s.st_nlink == 1
            and not (stat.S_IMODE(s.st_mode) & 0o077) and 500 <= s.st_size <= 12000):
        halt("DESK_FCM_IMPORT_SOURCE_UNSAFE")
    data = f.read(12001)
try:
    v = json.loads(data)
    assert len(data) <= 12000 and v["project_id"] == "agentzentrale-trading-desk"
    assert v["type"] == "service_account" and re.fullmatch(r"trading-desk-push(?:-[a-z0-9-]+)?@agentzentrale-trading-desk\.iam\.gserviceaccount\.com",v["client_email"])
    assert v["token_uri"] == "https://oauth2.googleapis.com/token"
    assert v["private_key"].startswith("-----BEGIN PRIVATE KEY-----")
except Exception:
    halt("DESK_FCM_IMPORT_WRONG_ACCOUNT")

if os.path.lexists(target):
    halt("DESK_FCM_IMPORT_ALREADY_INSTALLED")
tmp = None
try:
    with tempfile.NamedTemporaryFile(dir=secrets, prefix=".fcm-", delete=False) as t:
        tmp = t.name
        t.write(data)
        t.flush()
        os.fchmod(t.fileno(), 0o400)
        os.fchown(t.fileno(), 10001, 10001)
        os.fsync(t.fileno())
    os.link(tmp, target, follow_symlinks=False)
except OSError:
    halt("DESK_FCM_IMPORT_INSTALL_FAILED")
finally:
    if tmp is not None:
        os.unlink(tmp)
try:
    same = source.lstat()
    if (same.st_dev,same.st_ino,same.st_size,same.st_mtime_ns)==(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns):
        source.unlink()
    else:
        print("DESK_FCM_IMPORT_ORIGINAL_NOT_REMOVED")
except OSError:
    print("DESK_FCM_IMPORT_ORIGINAL_NOT_REMOVED")
print("DESK_FCM_IMPORT_OK", flush=True)
