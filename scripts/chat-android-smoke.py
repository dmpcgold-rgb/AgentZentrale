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


def chat(message):
    tap("Nachricht an die AgentZentrale")
    type_text(message)
    adb("shell", "input", "keyevent", "4")
    tap("Nachricht senden")


assert "Success" in adb("install", "predecessor/AgentZentrale-1.6.1-release.apk")
before = uid()
launch()
chat("Aufgabe: Rechnung pruefen")
label("Aufgaben-Agent · Gespeichert")
chat("Aufgabe: Rechnung bezahlen")
label("Aufgaben-Agent · Gespeichert")
chat("Notiz: Wien Plan A")
label("Notizen-Agent · Gespeichert")
# Stop only after the existing async storage effect persisted.
time.sleep(1)
adb("shell", "am", "force-stop", PKG)
assert "Success" in adb("install", "-r", "candidate/AgentZentrale-1.6.2-release.apk")
assert before == uid()
launch()
chat("Was steht an?")
label("Offene Aufgaben")
label("Rechnung pruefen")
label("Rechnung bezahlen")
chat("Suche in meinen Notizen nach Wien")
label("Passende Notizen")
label("Wien Plan A")
chat("Erledigt: Rechnung")
label("Rechnung pruefen")
label("Rechnung bezahlen")
tap("Als erledigt markieren: Rechnung pruefen")
label("Erledigt: Rechnung pruefen")
chat("Was steht an?")
label("Nur auf diesem Gerät · 1")
label("Rechnung bezahlen")
time.sleep(1)
adb("shell", "am", "force-stop", PKG)
launch()
chat("Zeig mir erledigte Aufgaben")
label("Erledigte Aufgaben")
label("Rechnung pruefen")
chat("Recherchiere: Testanfrage")
label("Recherche-Agent · Freigabe nötig")
tap("Freigaben öffnen")
label("Websuche: Testanfrage")
print("PASS: signed update 1.6.1→1.6.2, unchanged UID, preserved notes/tasks, explicit disambiguation, persisted outcome and existing approval.")
