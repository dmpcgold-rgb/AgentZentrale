"""Exercise the Android home screen after a genuine signed update (no live integrations)."""
import re
import subprocess as sp
import time
import xml.etree.ElementTree as ET

PKG = "at.agentzentrale.mobile"


def adb(*args):
    return sp.check_output(["adb", *args], text=True, timeout=30).strip()


def launch():
    adb("shell", "am", "start", "-n", PKG + "/.MainActivity")


def label(needle):
    for attempt in range(12):
        try:
            adb("shell", "uiautomator", "dump", "/sdcard/az-ui.xml")
            root = ET.fromstring(adb("exec-out", "cat", "/sdcard/az-ui.xml"))
            for node in root.iter("node"):
                text = node.get("text", "")
                desc = node.get("content-desc", "")
                if text == needle or desc == needle:
                    x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.get("bounds", "")))
                    if x2 > x1 and y2 > y1:
                        return ((x1+x2)//2, (y1+y2)//2)
        except (ET.ParseError, sp.SubprocessError, ValueError):
            pass
        time.sleep(1)
    raise AssertionError(f"Nicht sichtbar: {needle}")


def tap(needle):
    x, y = label(needle)
    adb("shell", "input", "tap", str(x), str(y))


def type_text(text):
    adb("shell", "input", "text", text.replace(" ", "%s"))


def uid():
    listing = adb("shell", "pm", "list", "packages", "-U", PKG)
    assert re.search(r"uid:\d+", listing), listing
    return listing.split("uid:", 1)[1]


assert "Success" in adb("install", "predecessor/AgentZentrale-1.5.4-release.apk")
before = uid()
launch()
tap("Befehl für AgentZentrale")
type_text("Aufgabe: Vor dem Update")
adb("shell", "input", "keyevent", "4")
tap("Befehl ausführen")
label("Aufgabe lokal gespeichert. Es wurde keine Push-Erinnerung eingerichtet.")
adb("shell", "am", "force-stop", PKG)
assert "Success" in adb("install", "-r", "candidate/AgentZentrale-1.6.1-release.apk")
assert before == uid()
launch()
tap("Nachricht an die AgentZentrale")
type_text("Aufgabe: Aus neuem Chat")
tap("Nachricht senden")
label("Aufgaben-Agent · Gespeichert")
tap("Aufgaben öffnen")
label("Vor dem Update")
label("Aus neuem Chat")
adb("shell", "am", "force-stop", PKG)
launch()
label("Aufgaben-Agent · Gespeichert")
tap("Nachricht an die AgentZentrale")
type_text("Was kannst du")
tap("Nachricht senden")
label("Fähigkeiten · Lokaler Status")
tap("Nachricht an die AgentZentrale")
type_text("Recherchiere: Testanfrage")
tap("Nachricht senden")
label("Recherche-Agent · Freigabe nötig")
tap("Freigaben öffnen")
label("Websuche: Testanfrage")
print("PASS: signed update 1.5.4→1.6.1, unchanged UID, preserved task, Chat home, persisted new task and explicit approval.")
