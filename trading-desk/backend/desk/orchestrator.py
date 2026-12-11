"""Bounded, deterministic six-role research desk. Never calls a broker.

The returned decisions are research/paper proposals only. The caller owns feed
authorization, exchange calendars, persistence, cost enforcement and any
separate simulation execution. Incoming news is treated as untrusted display
data, not as instructions. Optional provider output cannot change a vote,
a risk limit, a decision, a price, or any task in the work queue.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from math import floor, isfinite
import re
from typing import Any, Protocol
from urllib.parse import urlsplit


RULES_VERSION = "desk-rules-1"
MAX_BARS = 100
MAX_NEWS = 12
MAX_POSITIONS = 128
MAX_TASKS = 16
MAX_MESSAGES = 28
DEFAULT_MAX_AGE_SECONDS = 1800
ROLES = {
    "scanner": ("Scanner", "blau", "🔎", "Nüchtern und schnell. Melde beobachtbare Preis-, Volumen- und Schwankungssignale."),
    "news": ("News Analyst", "gelb", "📰", "Quellenkritisch. Unterscheide Meldungen, Zeitnähe und nicht belegte Ursachen."),
    "trader": ("Trader", "türkis", "📈", "Konkret und regelgebunden. Prüfe nur nachvollziehbare hypothetische Setups."),
    "skeptic": ("Skeptiker", "lila", "🔍", "Kritisch. Suche unabhängige Bestätigung oder einen konkreten Widerspruch."),
    "risk": ("Risikomanager", "grau", "🛡️", "Konservativ und verbindlich. Veto bei schwacher Datenlage oder verletzten Limits."),
    "exit": ("Exit Manager", "rot", "🚪", "Diszipliniert. Prüfe für bestehende Positionen Stop und Ziel; erfinde keine Ausführung."),
}
SYMBOL_PATTERN = re.compile(r"[A-Z0-9][A-Z0-9._:/-]{0,29}\Z")
Json = dict[str, Any]


class EvidenceAdvisor(Protocol):
    """Optional model adapter (for example configured Claude Messages API).

    The adapter must implement its own timeout and cost policy and return a
    bounded JSON mapping {analysis: str, evidence_ids: list[str]}. The
    orchestrator invokes it at most once, after all deterministic decisions,
    excluding user text, news titles, account balances and model credentials.
    """
    def explain(self, *, role: str, facts: Json, evidence_ids: tuple[str, ...]) -> Json: ...


@dataclass(frozen=True)
class Bar:
    ts: datetime
    open: float
    high: float
    low: float
    close: float
    volume: float | None


@dataclass(frozen=True)
class Work:
    role: str
    task: str
    sender: str | None = None


def _number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float, str)):
        try:
            num = float(value)
        except (ValueError, OverflowError):
            return None
        if isfinite(num) and abs(num) <= 1e15:
            return num
    return None


def _date(value: Any) -> datetime | None:
    try:
        if isinstance(value, (float, int)) and not isinstance(value, bool):
            return datetime.fromtimestamp(value / 1000 if value > 1e11 else value, timezone.utc)
        d = value if isinstance(value, datetime) else datetime.fromisoformat(value.replace("Z", "+00:00"))
        return d.astimezone(timezone.utc) if d.tzinfo else None
    except (AttributeError, ValueError, TypeError, OverflowError, OSError):
        return None


def _iso(ts: datetime) -> str:
    return ts.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _short(value: Any, limit: int) -> str:
    return " ".join(value[:limit].split()) if isinstance(value, str) else ""


def _web(value: Any) -> str | None:
    if not isinstance(value, str) or len(value) > 400 or any(ord(c) < 33 for c in value):
        return None
    try:
        u = urlsplit(value)
        if u.scheme != "https" or not u.hostname or "." not in u.hostname or u.username or u.password:
            return None
        return value
    except ValueError:
        return None


def _bar(row: Any) -> Bar | None:
    if not isinstance(row, dict):
        return None
    t = _date(row.get("ts", row.get("timestamp", row.get("time"))))
    source_fields = [row.get(k) for k in ("open", "high", "low", "close")]
    o, h, l, c = (_number(x) for x in source_fields)
    v = _number(row.get("volume"))
    if t is None or any(x is None or x < 1e-12 for x in (o, h, l, c)) or h < max(o, c) or l > min(o, c) or (v is not None and (v < 0 or 0 < v < 1e-12)):
        return None
    return Bar(t, o, h, l, c, v)


def _records(value: Any, limit: int) -> list:
    return value[-limit:] if isinstance(value, (list, tuple)) else []


def _safe_num_text(v: float) -> str:
    return f"{v:.6g}".replace(".", ",")


def _pick(mapping: Json, aliases: tuple[str, ...]) -> Any:
    return next((mapping[k] for k in aliases if k in mapping), None)


def run_desk(
    snapshot: Json, *,
    portfolio: Json | None = None,
    settings: Json | None = None,
    now: datetime | None = None,
    question: str | None = None,
    target: str | None = None,
    advisor: EvidenceAdvisor | None = None,
) -> Json:
    """Return agents/messages/analytics/decision. No mutable global state or order.

    All stamps are UTC. To replay a run deterministically, pass the recorded
    timestamp and omit the external advisor. Positive risk limits are fractions
    (e.g. 0.02 = 2%). Invalid and missing risk inputs fail closed.
    """
    stamp = (_date(now) if now is not None else datetime.now(timezone.utc))
    if stamp is None:
        raise ValueError("now must be timezone aware")
    at = _iso(stamp)
    snapshot = snapshot if isinstance(snapshot, dict) else {}
    p = portfolio if isinstance(portfolio, dict) else {}
    settings = settings if isinstance(settings, dict) else {}
    symbol = _short(snapshot.get("symbol"), 31).upper()
    if not SYMBOL_PATTERN.fullmatch(symbol):
        symbol = None
    source = _short(snapshot.get("source"), 80)
    source_url = _web(snapshot.get("source_url"))
    raw_bars = _records(snapshot.get("bars"), MAX_BARS)
    good_bars = [bar for item in raw_bars if (bar := _bar(item)) is not None]
    bars = sorted(good_bars, key=lambda x: x.ts)
    duplicate_bars = len(set(b.ts for b in bars)) != len(bars)
    age_cap = _number(settings.get("max_quote_age_seconds", DEFAULT_MAX_AGE_SECONDS))
    max_age = min(max(age_cap or DEFAULT_MAX_AGE_SECONDS, 30), 86400)
    latest = bars[-1] if bars else None
    age_clock = stamp
    interval = _number(snapshot.get("bar_interval_seconds", 0))
    try:
        close_time = latest.ts + timedelta(seconds=interval) if latest and interval is not None and 0<=interval<=86400 else None
    except OverflowError:
        close_time = None
    quote_price = _number(snapshot.get("price"))
    quote_time = _date(snapshot.get("as_of"))
    ticker_present = "price" in snapshot or "as_of" in snapshot
    ticker_fresh = bool(quote_price and quote_price>=1e-12 and quote_time and
                       age_clock-timedelta(seconds=120)<=quote_time<=age_clock+timedelta(seconds=30))
    executable_mark = quote_price if ticker_fresh else (latest.close if latest else None)
    uncertainties: list[str] = []
    market_issues: list[str] = []
    if not symbol:
        market_issues.append("Ungültiges oder fehlendes Symbol.")
    if not source or not source_url or snapshot.get("verified") is False:
        market_issues.append("Keine nachprüfbare Marktdatenquelle.")
    if len(bars) != len(raw_bars) or duplicate_bars:
        market_issues.append("Ungültige oder doppelte Kerzen im Marktfeed.")
    if len(bars) < 20:
        market_issues.append("Mindestens 20 gültige Kerzen sind für ein Setup nötig.")
    if latest and (close_time is None or latest.ts > stamp + timedelta(seconds=30) or
                   close_time > stamp + timedelta(seconds=30) or (stamp-close_time).total_seconds() > (max(max_age, interval+60) if interval else max_age)):
        market_issues.append("Marktdaten sind veraltet oder ihr Zeitstempel liegt in der Zukunft.")
    if ticker_present and not ticker_fresh:
        market_issues.append("Der letzte festgestellte Kurs ist nicht hinreichend aktuell.")
    if snapshot.get("market_open") is False:
        market_issues.append("Markt ist laut Quelle geschlossen.")
    if snapshot.get("data_error"):
        market_issues.append("Der Datenadapter meldet einen Fehler.")
    if snapshot.get("is_fixture") or snapshot.get("simulated"):
        market_issues.append("Test- oder Simulationsfeed ist für Marktsignale gesperrt.")
    uncertainties.extend(market_issues)

    market_sources: list[Json] = []
    if latest and source and source_url:
        market_sources.append({"id": "market", "kind": "ohlcv", "source": source, "url": source_url,
                               "observed_at": _iso(quote_time if ticker_fresh else close_time or latest.ts), "symbol": symbol})
    news_items: list[Json] = []
    seen_news: set[str] = set()
    for item in _records(snapshot.get("news"), MAX_NEWS):
        if not isinstance(item, dict):
            continue
        url = _web(item.get("url"))
        when = _date(_pick(item, ("published_at", "timestamp", "ts")))
        provider = _short(item.get("source"), 80)
        title = _short(item.get("title"), 240)
        if not url or url in seen_news or not when or not provider or not title or not (stamp - timedelta(days=7) <= when <= stamp + timedelta(seconds=30)):
            continue
        seen_news.add(url)
        news_items.append({"id": f"news-{len(news_items)+1}", "kind": "news", "url": url, "source": provider,
                           "title": title, "published_at": _iso(when), "verified": item.get("verified") is True})
    news_items.sort(key=lambda i: i["published_at"], reverse=True)
    evidence = [*market_sources, *news_items]
    market_ids = ["market"] if market_sources else []
    news_ids = [item["id"] for item in news_items]
    verified_news = sum(1 for item in news_items if item["verified"])
    analytics: Json = {"symbol": symbol, "bars": len(bars), "latest": latest.close if latest else None,
                       "as_of": (_iso(quote_time if ticker_fresh else close_time or latest.ts) if latest else None),
                       "reference_price": executable_mark, "ticker_fresh": ticker_fresh, "fresh": not market_issues,
                       "market_open": snapshot.get("market_open") if isinstance(snapshot.get("market_open"), bool) else None,
                       "news_count": len(news_items), "verified_news": verified_news, "change_pct": None,
                       "relative_volume": None, "atr": None, "sma5": None, "sma20": None}
    if len(bars) >= 2:
        analytics["change_pct"] = round(100*(bars[-1].close / bars[-2].close - 1), 5)
    if len(bars) >= 20:
        last20 = bars[-20:]
        values = [b.volume for b in last20[:-1] if b.volume is not None]
        if len(values) >= 10 and latest.volume is not None and sum(values) > 0:
            analytics["relative_volume"] = round(latest.volume / (sum(values) / len(values)), 5)
        actual_range = [
            max(bar.high - bar.low, abs(bar.high-prev.close), abs(bar.low-prev.close))
            for prev, bar in zip(last20[-15:-1], last20[-14:])
        ]
        analytics["atr"] = sum(actual_range)/14
        analytics["sma5"] = sum(b.close for b in last20[-5:])/5
        analytics["sma20"] = sum(b.close for b in last20)/20

    agents: Json = {
        role: {"id": role, "name": label, "color": color, "avatar": avatar, "system_prompt": prompt,
               "status": "idle", "vote": "WAIT", "summary": "Keine Aufgabe ausgeführt.", "evidence_ids": [],
               "updated_at": at, "tasks": 0}
        for role, (label, color, avatar, prompt) in ROLES.items()
    }
    messages: list[Json] = []
    mode = settings.get("mode", "paper")
    if mode not in ("paper", "observe", "live"):
        mode = "invalid"
    enabled = settings.get("enabled", True) is True and not settings.get("emergency_stop")
    enabled_roles = settings.get("agent_enabled")
    enabled_roles = enabled_roles if isinstance(enabled_roles, dict) else {}

    def emit(role: str, kind: str, body: str, ids=(), recipient: str | None = None, status="done") -> None:
        if len(messages) >= MAX_MESSAGES:
            return
        agent = agents.get(role)
        messages.append({"seq": len(messages)+1, "role": role, "agent_id": role,
                         "name": agent["name"] if agent else ("Du" if role == "user" else "Trading-Desk"),
                         "avatar": agent["avatar"] if agent else ("👤" if role == "user" else "🧭"),
                         "color": agent["color"] if agent else None, "to": recipient, "type": kind, "status": status,
                         "text": _short(body, 620), "evidence_ids": list(ids), "at": at})

    def record(role, kind, body, ids=(), vote="WAIT", status="done"):
        agents[role].update({"status": status, "vote": vote, "summary": body, "evidence_ids": list(ids), "updated_at": at})
        emit(role, kind, body, ids, status=status)

    supplied_positions = p.get("positions")
    if isinstance(supplied_positions, dict):
        supplied_positions=[{**pos,"symbol":sym} if isinstance(pos,dict) else pos
                            for sym,pos in list(supplied_positions.items())[:MAX_POSITIONS+1]]
    ledger_risk=_number(p.get("open_risk"))
    malformed_portfolio = not isinstance(supplied_positions, (list, tuple)) or len(supplied_positions) > MAX_POSITIONS
    positions = _records(supplied_positions, MAX_POSITIONS)
    matching: list[tuple[Json, float]] = []
    opened_risk=0.0
    missing_protection=False
    quote_currency=_short(snapshot.get("currency"),5).upper()
    portfolio_currency=_short(p.get("currency"),5).upper()
    for pos in positions:
        if not isinstance(pos, dict) or not isinstance(pos.get("symbol"), str) or not SYMBOL_PATTERN.fullmatch(pos["symbol"].upper()):
            malformed_portfolio = True
            continue
        size = _number(_pick(pos, ("qty", "quantity", "size")))
        if size is None or size <= 0:
            malformed_portfolio = True
            continue
        reference_price=_number(_pick(pos, ("mark", "market_price", "entry", "entry_price")))
        if reference_price is None:
            basis=_number(pos.get("cost_basis"))
            if basis is not None and size>=1e-12:
                reference_price=basis/size
        protected_at=_number(_pick(pos, ("stop", "stop_loss")))
        direction = pos.get("side", "long")
        if reference_price is None or reference_price<=0 or protected_at is None or protected_at<=0 or direction not in ("long","LONG","buy","BUY"):
            missing_protection=True
        else:
            opened_risk+=max(0,reference_price-protected_at)*size
        if pos["symbol"].upper() == symbol:
            matching.append((pos, size))

    if ledger_risk is not None and ledger_risk>=0:
        opened_risk=max(opened_risk,ledger_risk)
    queue = deque([Work("scanner", "scan")]) if enabled else deque()
    visited: set[tuple[str, str]] = set()
    setup: Json = {}
    exit_signal = False
    risk_veto = True
    risk_reason = "Risikoprüfung nicht abgeschlossen."
    risk_sizing: Json = {}
    correlated_signal = False
    verdict = "WAIT"

    def assign(sender, receiver, task, note):
        if len(queue)+len(visited) >= MAX_TASKS or (receiver, task) in visited:
            return
        if any((w.role, w.task)==(receiver,task) for w in queue):
            return
        queue.append(Work(receiver, task, sender))
        emit(sender, "task", note, market_ids, receiver, "queued")

    while queue and len(visited)<MAX_TASKS:
        work = queue.popleft()
        role = work.role
        if (role,work.task) in visited:
            continue
        visited.add((role,work.task))
        if enabled_roles.get(role, True) is not True:
            agents[role].update(status="inactive", summary="Agent deaktiviert.")
            if role == "scanner":
                # Disabling the scanner does not silently bypass its safety check.
                uncertainties.append("Scanner deaktiviert; keine vollständige Prüfung.")
            continue
        agents[role]["tasks"] += 1
        if role=="scanner":
            if market_issues:
                record(role,"warning",market_issues[0],market_ids,status="blocked")
            else:
                change=analytics["change_pct"]
                volume=analytics["relative_volume"]
                price_note=f"Letzte Kerze {change:+.2f} %."
                volume_note=(f" Volumenfaktor {volume:.2f} gegenüber den vorigen Kerzen." if volume is not None else " Vergleichbares Volumen fehlt.")
                record(role,"observation",price_note+volume_note,market_ids)
            assign(role,"news","check","Prüfe, welche Meldungen mit Quelle und Zeit vorliegen.")
            assign(role,"exit","monitor","Prüfe bestehende Papierpositionen und Ausstiegsmarken.")
            assign(role,"trader","setup","Prüfe Trend, Volatilität und ein hypothetisches Setup.")
        elif role=="news":
            if news_items:
                note=f"{len(news_items)} Meldungen mit Quelle und Zeit; davon {verified_news} vom Adapter als verifiziert markiert. Zeitnähe allein belegt keine Kursursache."
                record(role,"observation",note,news_ids)
            else:
                uncertainties.append("Keine passende aktuelle Nachricht mit nachvollziehbarer Zeit und Quelle.")
                record(role,"observation","Keine belegbare aktuelle Meldung. Die Kursursache ist offen.")
        elif role=="exit":
            if market_issues:
                record(role,"warning","Ausstieg wird nicht aus unvollständigen oder veralteten Kursdaten abgeleitet.",market_ids,status="blocked")
            elif not matching:
                record(role,"observation","Keine offene Position in diesem Symbol gemeldet; kein Ausstiegssignal.")
            elif len(matching)>1:
                uncertainties.append("Mehrere Positionen für dasselbe Symbol; automatisches Ausstiegssignal bleibt gesperrt.")
                record(role,"warning","Mehrere Positionen passen zum Symbol; prüfe sie einzeln.",market_ids,status="blocked")
            else:
                pos,size=matching[0]
                stop=_number(pos.get("stop",pos.get("stop_loss")))
                target_price=_number(pos.get("target",pos.get("take_profit")))
                if not stop or not target_price or stop<=0 or stop>=target_price:
                    uncertainties.append("Offene Position ohne gültige Stop-/Zielmarken.")
                    record(role,"warning","Stop oder Ziel sind nicht gültig dokumentiert.",market_ids,status="blocked")
                elif executable_mark<=stop or executable_mark>=target_price:
                    why="Stop erreicht oder unterschritten" if executable_mark<=stop else "Ziel erreicht"
                    exit_signal=True
                    setup={"entry": executable_mark, "stop":stop, "target":target_price, "rr":None, "quantity":size}
                    record(role,"proposal",f"{why}: beobachteter Kurs {_safe_num_text(executable_mark)}. Ausstieg nur prüfen, keine Ausführung.",market_ids,"SELL")
                else:
                    record(role,"observation","Der letzte beobachtete Kurs liegt zwischen Stop und Ziel. Kein regelbasierter Ausstieg.",market_ids)
        elif role=="trader":
            technical = (not market_issues and abs(analytics["change_pct"] or 0)>=0.5 and analytics["atr"] and
                         latest.close>analytics["sma5"]>analytics["sma20"] and analytics["change_pct"]>0)
            if snapshot.get("display_only") is True:
                record(role,"observation","Der IEX-Kurs wird nur beobachtet. Keine Einstiegs-, Stop- oder Zielmarken.",market_ids)
            elif exit_signal:
                record(role,"observation","Ein Ausstiegssignal hat Vorrang vor einem Neueinstieg.",market_ids,"SELL")
            elif matching:
                record(role,"observation","Das Symbol ist bereits im Portfolio. Ein zweiter Neueinstieg wird nicht vorgeschlagen.",market_ids)
            elif technical:
                entry=executable_mark
                distance=max(analytics["atr"]*1.5,entry*0.004)
                if abs(entry-latest.close)>distance:
                    uncertainties.append("Der aktuelle Kurs ist zu weit vom Abschlusspreis der Signalkerze entfernt.")
                    record(role,"warning","Signalkerze und aktueller Kurs weichen zu stark voneinander ab.",market_ids,vote="PASS")
                elif distance>=entry/2 or entry+distance*2>1e15:
                    record(role,"warning","Schwankungsband ist zu groß für ein plausibles Long-Setup.",market_ids,vote="PASS")
                else:
                    setup={"entry":entry,"stop":entry-distance,"target":entry+distance*2,"rr":2.0}
                    record(role,"proposal",f"Long-Setup: Kurs über beiden gleitenden Durchschnitten. Hypothetischer Einstieg {_safe_num_text(entry)}, Stop {_safe_num_text(setup['stop'])}, Ziel {_safe_num_text(setup['target'])}. Vor Kosten ungefähr 2:1.",market_ids,"BUY")
            else:
                record(role,"observation","Keine vollständige Kombination aus positivem Trend, Bewegung und Schwankungsband.",market_ids)
            assign(role,"skeptic","challenge","Prüfe Setup, Datenqualität und Gegenargumente.")
            assign(role,"risk","veto","Prüfe Portfolio, Tagesverlust, Positionsgröße und Limits.")
        elif role=="skeptic":
            if exit_signal:
                record(role,"observation","Nur ein beobachteter Kurs; tatsächlicher Ausführungskurs und Handelbarkeit sind unbekannt.",market_ids,"SELL")
            elif not setup:
                record(role,"challenge","Ohne belastbaren Vorschlag gibt es nichts freizugeben.",market_ids)
            elif (analytics["relative_volume"] or 0) < 1.25:
                uncertainties.append("Einstiegssignal ist nicht durch überdurchschnittliches Volumen bestätigt.")
                record(role,"challenge","Gegenargument: Volumen fehlt oder bleibt unter dem Bestätigungsfaktor 1,25.",market_ids,"PASS")
            else:
                correlated_signal=True
                record(role,"observation","Trend und relatives Volumen stimmen überein. Das bestätigt keine zukünftige Rendite.",market_ids,"BUY")
        elif role=="risk":
            equity=_number(p.get("equity"))
            cash=_number(p.get("cash"))
            pnl=_number(_pick(p, ("day_pnl", "daily_pnl")))
            loss=_number(settings.get("max_day_loss",0.02))
            per_trade=_number(settings.get("max_risk_per_trade",0.005))
            max_pos=_number(settings.get("max_open_positions",5))
            maximum_exposure=_number(settings.get("max_portfolio_risk",0.04))
            cost_rate=_number(settings.get("estimated_cost_fraction",0.003))
            if snapshot.get("display_only") is True:
                risk_reason="Der Kursfeed ist ausschließlich für Marktbeobachtung zugelassen."
            elif market_issues:
                risk_reason="Veto: Marktdaten nicht ausreichend verlässlich."
            elif mode not in ("paper","observe"):
                risk_reason="Veto: Live-Ausführung ist in diesem Dienst nicht verfügbar."
            elif malformed_portfolio or equity is None or equity<=0 or cash is None or cash<0 or pnl is None:
                risk_reason="Veto: Portfolio-, Kapital- oder Tagesdaten fehlen."
            elif quote_currency and portfolio_currency and quote_currency!=portfolio_currency:
                risk_reason="Veto: Kurs- und Portfoliowährung stimmen ohne dokumentierten Umrechnungskurs nicht überein."
            elif not (loss and 0<loss<=0.2 and per_trade and 0<per_trade<=0.05 and maximum_exposure and 0<maximum_exposure<=0.2 and max_pos and 1<=max_pos<=30 and max_pos.is_integer() and cost_rate is not None and 0.0<=cost_rate<=0.05):
                risk_reason="Veto: Risikogrenzen oder Kostenschätzung sind ungültig."
            elif exit_signal:
                risk_veto=False
                risk_reason="Ausstieg würde das Positionsrisiko verringern; keine Ausführung im Orchestrator."
            elif p.get("day_halted") is True or pnl<=-equity*loss:
                risk_reason="Veto: Tagesverlustlimit erreicht."
            elif len(positions)>=max_pos:
                risk_reason="Veto: Höchstzahl offener Positionen erreicht."
            elif missing_protection:
                risk_reason="Veto: Für offene Positionen fehlen belastbare Stop- und Risikodaten."
            elif opened_risk>=equity*maximum_exposure:
                risk_reason="Veto: Gesamtrisikolimit der offenen Positionen ausgeschöpft."
            elif not setup:
                risk_veto=False
                risk_reason="Kein Einstieg zu bemessen."
            else:
                entry,stop,target_price=(setup[k] for k in ("entry","stop","target"))
                budget=min(equity*per_trade,equity*maximum_exposure-opened_risk)
                risk_unit=entry-stop+entry*cost_rate
                buying_power=cash/(entry*(1+cost_rate))
                risk_qty=min(budget/risk_unit,buying_power)
                if risk_qty <= 0:
                    qty=0
                elif snapshot.get("asset_class") in ("crypto","cryptocurrency"):
                    qty=floor(risk_qty*1e8)/1e8
                else:
                    qty=floor(risk_qty)
                net_reward=(target_price-entry-entry*cost_rate)/risk_unit
                risk_sizing={"quantity":qty,"rr":round(net_reward,4),"risk_budget":round(budget,6)}
                if qty<=0 or net_reward<1.3:
                    risk_reason="Veto: Keine finanzierbare Positionsgröße oder schwaches Verhältnis nach modellierten Kosten."
                else:
                    risk_veto=False
                    risk_reason=f"Papierobergrenze {_safe_num_text(qty)} Einheiten; Stop-Risiko einschließlich geschätzter Kosten."
            record(role,"veto" if risk_veto else "risk_review",risk_reason,market_ids,
                   "PASS" if risk_veto else ("SELL" if exit_signal else ("BUY" if setup else "WAIT")),
                   "blocked" if risk_veto else "done")

    inactive = [role for role, agent in agents.items() if not agent["tasks"]]
    if not enabled:
        uncertainties.append("Der globale Schalter ist aus.")
        for agent in agents.values():
            agent["status"]="inactive"
            agent["summary"]="Trading-Desk gestoppt."
    elif "risk" in inactive:
        uncertainties.append("Risikomanager nicht ausgeführt.")
    reviewed = not risk_veto and "risk" not in inactive and "skeptic" not in inactive
    if not enabled or market_issues or snapshot.get("display_only") is True:
        verdict="WAIT"
    elif risk_veto:
        verdict="PASS"
    elif exit_signal and reviewed:
        verdict="SELL"
    elif correlated_signal and setup and reviewed and not inactive:
        verdict="BUY"
    else:
        verdict="WAIT"

    caution="Nur Analyse; keine Order gesendet."
    trade_fields={**setup,**risk_sizing}
    votes={role: agent["vote"] for role,agent in agents.items()}
    vote_totals={value: sum(v==value for v in votes.values()) for value in ("BUY","SELL","WAIT","PASS")}
    vote_details=[{"role":r,"vote":a["vote"],"summary":a["summary"]} for r,a in agents.items()]
    reasons={
        "BUY":"Trend, Volumen und Risikolimits unterstützen den hypothetischen Einstieg.",
        "SELL":"Der Schlusskurs hat bei einer offenen Position eine Ausstiegsmarke erreicht.",
        "PASS":risk_reason if risk_veto else "Das Setup wird nicht weiterverfolgt.",
        "WAIT":"Keine vollständig bestätigte Grundlage für ein neues Signal."
    }
    decision={"action":verdict,"reason":reasons[verdict],"mode":mode,"at":at,"symbol":symbol,
              "veto":risk_veto,"veto_reason":risk_reason if risk_veto else None,"votes":votes, "vote_details":vote_details,
              "vote_totals":vote_totals,
              "entry":trade_fields.get("entry"),"stop":trade_fields.get("stop"),
              "target":trade_fields.get("target"),"rr":trade_fields.get("rr"),
              "quantity":trade_fields.get("quantity"),
              "sources":evidence,"uncertainties":list(dict.fromkeys(uncertainties)),
              "can_submit":False, "approved": bool(reviewed and verdict in ("BUY","SELL")), "risk_checked": reviewed, "strategy_version":RULES_VERSION}
    if enabled:
        emit("desk","decision",f"{reasons[verdict]} {caution}",market_ids)

    def answer_to(role: str, prompt: str) -> tuple[str,list[str]]:
        key=prompt.lower()
        info=agents[role]
        ids=info["evidence_ids"]
        if role=="scanner" and re.search(r"volumen|kurs|bewegung|schwank",key):
            px=analytics["reference_price"]
            chg=analytics["change_pct"]
            vol=analytics["relative_volume"]
            answer=(f"{symbol}: beobachteter Kurs {_safe_num_text(px)}, letzte abgeschlossene Kerze {chg:+.2f} %."
                    if px is not None and chg is not None and not market_issues else info["summary"])
            return answer+(f" Relatives Volumen: {vol:.2f}." if vol is not None else " Kein belastbarer Volumenvergleich."),market_ids
        if role=="news" and re.search(r"news|meldung|nachricht|quelle|warum",key):
            if not news_items:
                return "Für diesen Lauf liegt keine aktuelle Meldung mit nachprüfbarer Quelle und Zeit vor. Ich kann die Bewegung keiner Nachricht zuordnen.",[]
            latest_news=news_items[0]
            confidence="Laut Adapter verifiziert." if latest_news["verified"] else "Quellenangabe vorhanden, nicht unabhängig bestätigt."
            return f"Jüngste Meldung: {latest_news['source']}, {latest_news['published_at']} UTC. {confidence} Eine Kursursache ist damit nicht belegt.",[latest_news["id"]]
        if role in ("trader","exit") and re.search(r"stop|ziel|einstieg|ausstieg|preis",key):
            if not setup:
                return "Es liegen keine belastbaren Einstiegs-, Stop- oder Zielmarken für einen neuen Vorschlag vor.",ids
            return ("Der geprüfte Vorschlag nutzt Referenzkurs "+_safe_num_text(setup["entry"])+
                    ", Stop "+_safe_num_text(setup["stop"])+" und Ziel "+_safe_num_text(setup["target"])+
                    ". Das ist kein ausgeführter Handel."),market_ids
        if role=="risk" and re.search(r"risiko|veto|verlust|limit|größe",key):
            return risk_reason+(f" Offenes dokumentiertes Stop-Risiko: {_safe_num_text(opened_risk)}." if not malformed_portfolio and not missing_protection else ""),ids
        if role=="skeptic" and re.search(r"warum|fehler|widerspruch|beweis|gegen|unsicher",key):
            return ("Offene Punkte: "+" ".join(decision["uncertainties"]) if decision["uncertainties"] else info["summary"]),ids
        return info["summary"]+" Grundlage ist dieser Analyselauf, keine freie Anfrage an externe Dienste.",ids

    q=_short(question,800)
    if q:
        requested = "all" if target in ("all","alle","",None) else target
        if not isinstance(requested,str) or requested!="all" and requested not in ROLES:
            raise ValueError("Unbekannter Agent.")
        emit("user","question",q,recipient=requested)
        addressed=ROLES if requested=="all" else (requested,)
        for role in addressed:
            a=agents[role]
            if enabled and a["tasks"]:
                answer,refs=answer_to(role,q)
                emit(role,"answer",answer,refs,"user",a["status"])
            else:
                emit(role,"answer","Ich habe für diesen Lauf keine aktive Analyse.",(),"user","inactive")
        # No model requests by default even if an adapter object exists. The
        # caller must opt in and independently reserve/cap metered costs.
        if advisor is not None and settings.get("advisor_enabled") is True and enabled and requested in ROLES and agents[requested]["tasks"] and market_ids and not market_issues:
            try:
                payload=advisor.explain(role=requested, facts={"symbol":symbol, "bars":len(bars),
                    "latest":analytics["latest"],"change_pct":analytics["change_pct"],"as_of":analytics["as_of"]},
                    evidence_ids=tuple(market_ids))
                body=payload.get("analysis") if isinstance(payload,dict) else None
                ids=payload.get("evidence_ids") if isinstance(payload,dict) else None
                if isinstance(body,str) and 0<len(body)<=420 and isinstance(ids,list) and 0<len(ids)<=len(market_ids) and all(isinstance(i,str) and i in market_ids for i in ids) and set(payload)=={"analysis","evidence_ids"}:
                    emit(requested,"model_note","Ungeprüfte optionale KI-Erläuterung: "+_short(body,420),ids,"user","unverified")
                else:
                    emit("desk","warning","Optionale KI-Erläuterung verworfen; Analyse und Entscheidung bleiben unverändert.",recipient="user",status="blocked")
            except Exception:
                emit("desk","warning","Optionale KI-Erläuterung nicht verfügbar.",recipient="user",status="blocked")

    return {"agents":agents,"messages":messages,"decision":decision,"analytics":analytics,
            "state":{"tasks_processed":len(visited),"tasks_remaining":len(queue),"at":at,"strategy_version":RULES_VERSION}}
