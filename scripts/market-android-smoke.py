"""Verify signed 1.6.11 → 1.6.14, real IME geometry and market navigation."""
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


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.get("bounds", ""))))


def layout():
    adb("shell", "uiautomator", "dump", "/sdcard/az-layout.xml")
    nodes = list(ET.fromstring(adb("exec-out", "cat", "/sdcard/az-layout.xml")).iter("node"))
    edit = next(n for n in nodes if n.get("package") == PKG and n.get("class") == "android.widget.EditText")
    send = next(n for n in nodes if n.get("package") == PKG and n.get("content-desc") == "Nachricht senden")
    return edit, send


def visible_ime_top():
    # Use the platform IME inset, not a guessed keyboard height or a clipped UI node.
    state = adb("shell", "dumpsys", "window", "displays")
    top = []
    for line in state.splitlines():
        if not re.search(r"\btype=ime\b", line, re.I) or not re.search(r"\b(?:mVisible|visible)=true\b", line, re.I):
            continue
        rect = re.search(r"(?:mFrame|frame)=\[(\d+),(\d+)\]\[(\d+),(\d+)\]", line)
        if rect and int(rect[2]) < int(rect[4]):
            top.append(int(rect[2]))
    return min(top) if top else None


def wait_ime(show):
    last = None
    for _ in range(20):
        last = visible_ime_top()
        if bool(last is not None) == show:
            return last
        time.sleep(0.35)
    raise AssertionError(f"Android IME visibility did not become {show}; last top: {last}")


def assert_above_ime(draft_text, closed_layout):
    keyboard_top = wait_ime(True)
    edit, send = layout()
    for node, previous in zip((edit, send), closed_layout):
        x1, y1, x2, y2 = bounds(node)
        assert x2 > x1 and y2 - y1 >= bounds(previous)[3] - bounds(previous)[1] - 4, node.attrib
        assert y2 <= keyboard_top, (node.attrib, keyboard_top)
    assert bounds(edit)[3] < bounds(closed_layout[0])[3], edit.attrib
    if draft_text is not None:
        assert edit.get("text") == draft_text, edit.attrib
    return edit


def keyboard_regression(tail_marker):
    probe = "Aufgabe: Tastatur Regression"
    wait_ime(False)
    closed = layout()
    x, y = label("Chat-Eingabefeld", edit=True)
    adb("shell", "input", "tap", str(x), str(y))
    assert_above_ime(None, closed)
    label(tail_marker, seek_recent=False)
    type_text(probe)
    assert_above_ime(probe, closed)
    adb("shell", "input", "keyevent", "4")
    wait_ime(False)
    edit, _ = layout()
    assert edit.get("text") == probe and abs(bounds(edit)[3] - bounds(closed[0])[3]) <= 16, edit.attrib
    x, y = label("Chat-Eingabefeld", edit=True)
    adb("shell", "input", "tap", str(x), str(y))
    assert_above_ime(probe, closed)
    label(tail_marker, seek_recent=False)
    adb("shell", "input", "keyevent", "KEYCODE_ENTER")
    label("Aufgaben-Agent · Gespeichert")
    wait_ime(False)
    print("PASS: real software keyboard, readable draft and send button, preserved draft after hide/reopen, Enter sends.")


adb("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "1")
assert "Success" in adb("install", "predecessor/AgentZentrale-1.6.11-release.apk")
before = uid()
launch()
# The signed predecessor launches at Start, not Chat. Navigate normally before seeding user data.
label("Deine Übersicht", seek_recent=False)
tap("Chat", seek_recent=False)
label("Chat-Eingabefeld", edit=True)
chat("Aufgabe: Markt Regression", use_enter=False)
label("Aufgaben-Agent · Gespeichert")
time.sleep(1)
adb("shell", "am", "force-stop", PKG)
assert "Success" in adb("install", "-r", "candidate/AgentZentrale-1.6.14-release.apk")
assert before == uid()
launch()
label("Deine Übersicht", seek_recent=False)
for tile in ("Markt und Welt", "GitHub-Agent", "WESTbahn", "Verlauf", "Einstellungen öffnen"):
    label(tile, seek_recent=False)
tap("Schnellbefehle", seek_recent=False)
label("Was soll ich erledigen?")
tap("Chat")
label("Chat-Eingabefeld", edit=True)
tap("Start")
label("Deine Übersicht", seek_recent=False)
tap("Chat")
print("PASS: cold app start opens the compact dashboard; tools are visible before scrolling; quick commands and Chat remain available.")
chat("Was steht an?")
label("Offene Aufgaben")
label("Markt Regression")
tap("Ergebnis schließen")
for index in range(7):
    chat(f"Aufgabe: Verlauf Test {index}")
    label(f"Aufgabe: Verlauf Test {index}", seek_recent=False)
keyboard_regression("Aufgabe: Verlauf Test 6")
chat("Sag mir Aktien Kurs")
label("Markt-Agent · Aktie gesucht")
chat("Nividia")
label("Wiener Börse öffnen")
print("PASS: newest chat bubble remains visible with IME; casual stock question and NVIDIA follow-up use stock tool.")
chat("Was steht an?")
label("Offene Aufgaben")
label("Tastatur Regression")
chat("Markt-Agent")
label("Markt und Welt")
label("Öffentliche Daten · kein Handel")
tap("Weltnachrichten")
label("Aktuelle Meldungen")
tap("Märkte")
label("Kursüberblick")
adb("shell", "input", "keyevent", "4")
label("Chat-Eingabefeld", edit=True)
chat("Weltnachrichten")
label("Aktuelle Meldungen")
label("Markt und Welt")
label("Öffentliche Daten · kein Handel")
print("PASS: verified signed Android update, unchanged UID, preserved task, actual Enter opening market and news, both tabs.")


tap("Trading-Desk")
label("Trading-Desk-Server nicht eingerichtet")
label("Private Desk-HTTPS-Adresse")
adb("shell", "uiautomator", "dump", "/sdcard/az-unconnected-desk.xml")
unconnected = adb("exec-out", "cat", "/sdcard/az-unconnected-desk.xml")
assert "Gesamtvermögen" not in unconnected and "Desk-Urteil:" not in unconnected
tap("Bisherige Marktübersicht öffnen")
label("Indizes")
print("PASS: real Trading-Desk entry safely shows disconnected v2 setup and legacy navigation.")
tap("Aktien")
label("Aktien-Watchlist")
label("Name oder ISIN suchen")
tap("ETFs")
label("ETF-Watchlist")
label("Name oder ISIN suchen")
adb("shell", "uiautomator", "dump", "/sdcard/az-ui.xml")
assert "Demo-Szenario" not in adb("exec-out", "cat", "/sdcard/az-ui.xml")
print("PASS: Aktien and ETFs have searchable watchlists in the signed APK and no demo selector.")


tap("Indizes")
tap("Belege und Verlauf")
label("Gruppenchat · Trading-Desk")
for role in ("Scanner", "News", "Trader", "Risiko", "Kontrolle", "Skeptiker"):
    # Role states vary according to actual source availability; assert the prefix.
    seen = False
    for _ in range(8):
        adb("shell", "uiautomator", "dump", "/sdcard/az-ui.xml")
        nodes = list(ET.fromstring(adb("exec-out", "cat", "/sdcard/az-ui.xml")).iter("node"))
        if any(n.get("text", "").startswith(role + " ·") or n.get("content-desc", "").startswith(role + " ·") for n in nodes):
            seen = True
            break
        scroll = next((n for n in nodes if n.get("class") == "android.widget.ScrollView" and n.get("package")==PKG), None)
        assert scroll is not None, "Trading-Desk scroll view not found"
        x1,y1,x2,y2 = bounds(scroll)
        x = str((x1+x2)//2)
        adb("shell", "input", "swipe", x, str(y2-(y2-y1)//5), x, str(y1+(y2-y1)//4), "350")
    assert seen, f"Role missing from the Trading Desk: {role}"
label("Was ist belegt?")
tap("Warum dieses Urteil?")
tap("Welches Risiko?")
label("Nachkontrolle")
print("PASS: Trading Desk group thread shows all six roles, evidence explanations and follow-up review.")


# Reopen the desk from top after preceding evidence tab assertions.
def scroll_market_up():
    adb("shell", "uiautomator", "dump", "/sdcard/az-ui.xml")
    nodes = list(ET.fromstring(adb("exec-out", "cat", "/sdcard/az-ui.xml")).iter("node"))
    scroll = next((node for node in nodes if node.get("class") == "android.widget.ScrollView"
                   and node.get("package")==PKG), None)
    if scroll is None:
        return
    x1,y1,x2,y2 = bounds(scroll)
    x = str((x1+x2)//2)
    adb("shell", "input", "swipe", x, str(y1+(y2-y1)//5), x, str(y2-(y2-y1)//6), "300")

for _ in range(7):
    scroll_market_up()
tap("Cockpit")
label("Desk: Volumen")
tap("Desk: Ausstieg")
label("NACHKONTROLLE · KEINE ECHTE POSITION")
tap("Warum jetzt?")
label("SKEPTIKER · Warum jetzt?")
label("Frage an den Trading-Desk")
tap("Frage an den Trading-Desk")
type_text("Risiko?")
tap("Frage an den Trading-Desk senden")
label("RISIKO · Risiko?")
adb("shell", "input", "keyevent", "4")
print("PASS: cockpit allows role selection, evidence-only exit, quick questions and composer on signed Android.")
