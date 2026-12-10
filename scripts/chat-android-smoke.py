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


def label(needle, *, edit=False, seek_recent=True):
    seen = []
    for attempt in range(12):
        try:
            adb("shell", "uiautomator", "dump", "/sdcard/az-ui.xml")
            root = ET.fromstring(adb("exec-out", "cat", "/sdcard/az-ui.xml"))
            for node in root.iter("node"):
                text = node.get("text", "")
                desc = node.get("content-desc", "")
                klass = node.get("class", "")
                if text or desc or klass.endswith("EditText"):
                    seen.append((klass, text, desc))
                match = (klass.endswith("EditText") and node.get("package") == PKG) if edit else (text == needle or desc == needle)
                if match:
                    x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.get("bounds", "")))
                    if x2 > x1 and y2 > y1:
                        return ((x1+x2)//2, (y1+y2)//2)
            # The IME resize and scrollToEnd can land in different frames.
            # Android only includes visible chat bubbles in the UI tree.
            if not edit and seek_recent and attempt in (1, 3, 5):
                for node in root.iter("node"):
                    if node.get("class") != "android.widget.ScrollView" or node.get("package") != PKG:
                        continue
                    x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.get("bounds", "")))
                    if y2 - y1 < 150:
                        continue
                    x = (x1 + x2) // 2
                    gap = (y2 - y1) // 5
                    adb("shell", "input", "swipe", str(x), str(y2-gap), str(x), str(y1+gap), "250")
                    break
        except (ET.ParseError, sp.SubprocessError, ValueError):
            pass
        time.sleep(1)
    raise AssertionError(f"Nicht sichtbar: {needle}; sichtbar: {seen[-80:]}")


def tap(needle, *, seek_recent=True):
    x, y = label(needle, seek_recent=seek_recent)
    adb("shell", "input", "tap", str(x), str(y))


def type_text(text):
    adb("shell", "input", "text", text.replace(" ", "%s"))


def uid():
    listing = adb("shell", "pm", "list", "packages", "-U", PKG)
    assert re.search(r"uid:\d+", listing), listing
    return listing.split("uid:", 1)[1]


def chat(message, *, use_enter=True):
    x, y = label("Chat-Eingabefeld", edit=True)
    adb("shell", "input", "tap", str(x), str(y))
    type_text(message)
    if use_enter:
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
    else:
        adb("shell", "input", "keyevent", "4")
        tap("Nachricht senden")


assert "Success" in adb("install", "predecessor/AgentZentrale-1.6.3-release.apk")
before = uid()
launch()
chat("Aufgabe: Rechnung pruefen", use_enter=False)
label("Aufgaben-Agent · Gespeichert")
chat("Aufgabe: Rechnung bezahlen", use_enter=False)
label("Aufgaben-Agent · Gespeichert")
chat("Notiz: Wien Plan A", use_enter=False)
label("Notizen-Agent · Gespeichert")
# Stop only after the existing async storage effect persisted.
time.sleep(1)
adb("shell", "am", "force-stop", PKG)
assert "Success" in adb("install", "-r", "candidate/AgentZentrale-1.6.4-release.apk")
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
chat("Wie gross ist der Mond?")
label("Der Mond hat einen Durchmesser von rund 3.475 km.")
chat("Die Erde")
label("Die Erde hat einen mittleren Durchmesser von rund 12.742 km.")
chat("Sonne")
label("Die Sonne hat einen Durchmesser von rund 1,4 Millionen km.", seek_recent=True)
chat("Schau mal GitHub nach")
label("GitHub · Ziel fehlt", seek_recent=True)
tap("GitHub öffnen", seek_recent=True)
label("GitHub-Agent")
adb("shell", "input", "keyevent", "4")
chat("Recherchiere: Testanfrage", use_enter=False)
label("Recherche-Agent · Freigabe nötig", seek_recent=True)
tap("Freigaben öffnen", seek_recent=True)
label("Websuche: Testanfrage")
# The Android tab text is a child, not a clickable tab. Relaunch on Chat
# after verifying that the guarded request remains in the approval queue.
adb("shell", "am", "force-stop", PKG)
launch()
chat("GitHub-Projekt: Gym Coach")
label("Für GitHub-Projekte zuerst den Server in den Einstellungen verbinden.")
print("PASS: signed update 1.6.3→1.6.4, unchanged UID, preserved notes/tasks, explicit disambiguation, persisted outcome existing approval, Enter submits, sourced dimensions and GitHub navigation.")
