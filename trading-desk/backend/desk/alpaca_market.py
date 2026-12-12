"""Private, explicitly configured read-only Alpaca Basic/IEX adapter.

Single-venue reports are observational, not executable prices. This module has
no broker order URLs, never upgrades a subscription and never requests SIP.
"""
from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from math import isfinite
import os
from pathlib import Path
import re
from typing import Mapping
from zoneinfo import ZoneInfo
import httpx

API = "https://data.alpaca.markets/v2/stocks"
CLOCK = "https://paper-api.alpaca.markets/v2/clock"
SOURCE = "Alpaca Basic · IEX"
DOCS = "https://docs.alpaca.markets/us/docs/about-market-data-api"
CLOCK_DOCS = "https://docs.alpaca.markets/us/reference/legacyclock"
NY = ZoneInfo("America/New_York")
MAX_QUOTE_SECONDS = 120
BARS_LIMIT = 250
INTERVAL_SECONDS = 3600
HISTORY_DELAY = timedelta(minutes=16)
INSTRUMENTS = {
    "AAPL": ("stock","Apple"),
    "MSFT": ("stock","Microsoft"),
    "NVDA": ("stock","NVIDIA"),
    "SPY": ("etf","SPDR S&P 500 ETF Trust"),
    "QQQ": ("etf","Invesco QQQ Trust"),
    "AMZN": ("stock","Amazon"), "GOOGL": ("stock","Alphabet"),
    "META": ("stock","Meta"), "AMD": ("stock","AMD"),
    "TSLA": ("stock","Tesla"), "BRK.B": ("stock","Berkshire Hathaway B"),
    "URTH": ("etf","iShares MSCI World ETF (USD)"),
    "VOO": ("etf","Vanguard S&P 500 ETF"), "VTI": ("etf","Vanguard Total Stock Market ETF"),
    "VT": ("etf","Vanguard Total World Stock ETF"),
    "IWV": ("etf","iShares Russell 3000 ETF"), "IWM": ("etf","iShares Russell 2000 ETF"),
    "GLD": ("etf","SPDR Gold Shares"), "VEA": ("etf","Vanguard FTSE Developed Markets ETF"),
}

REGIONAL_CATALOG=json.loads(Path(__file__).with_name("regional_equities.json").read_text(encoding="utf-8"))
REGIONAL_ITEMS=tuple(REGIONAL_CATALOG["items"])
US_WATCH=tuple(row["symbol"] for row in REGIONAL_ITEMS if row["region"]=="usa")
INSTRUMENTS.update({r["symbol"]:("stock",r["name"]) for r in REGIONAL_ITEMS if r["region"]=="usa"})


class EquityUnavailable(Exception):
    pass


def _credential(env: Mapping[str,str], name: str) -> str:
    value = env.get(name)
    secret_file = env.get(name+"_FILE")
    if value and secret_file:
        raise EquityUnavailable("IEX-Zugang ist nicht eindeutig konfiguriert.")
    if secret_file:
        try:
            with Path(secret_file).open("r", encoding="utf-8") as handle:
                value=handle.read(513)
        except (OSError,ValueError,UnicodeError):
            raise EquityUnavailable("IEX-Zugang ist serverseitig nicht lesbar.") from None
    value=(value or "").strip()
    if not re.fullmatch(r"[!-~]{8,512}", value):
        raise EquityUnavailable("IEX benötigt gültige serverseitige Zugangsdaten.")
    return value


@dataclass(frozen=True, repr=False)
class Config:
    api_key: str
    api_secret: str

    @classmethod
    def from_env(cls, env: Mapping[str,str] | None = None) -> Config:
        env = os.environ if env is None else env
        if env.get("DESK_ALPACA_IEX_ENABLED") != "1":
            raise EquityUnavailable("IEX ist nicht eingerichtet. Aktie/ETF: kein verbundener Kursfeed.")
        return cls(_credential(env,"DESK_ALPACA_KEY_ID"),_credential(env,"DESK_ALPACA_SECRET_KEY"))

    def headers(self) -> dict[str,str]:
        return {"Accept":"application/json","APCA-API-KEY-ID":self.api_key,"APCA-API-SECRET-KEY":self.api_secret}


def _stamp(value: str) -> datetime:
    if not isinstance(value,str) or len(value)>42:
        raise ValueError("invalid ISO timestamp")
    parsed = datetime.fromisoformat(value.replace("Z","+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("provider clock must be timezone aware")
    return parsed.astimezone(timezone.utc)


def _iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00","Z")


def _number(value, *, positive=True) -> float:
    if isinstance(value,bool) or not isinstance(value,(int,float,str)):
        raise ValueError("invalid number")
    actual=float(value)
    if not isfinite(actual) or actual > 1e15 or actual < (1e-12 if positive else 0):
        raise ValueError("invalid number")
    return actual


def _json(response):
    if response.status_code in (401,403):
        raise EquityUnavailable("IEX-Kurszugang verweigert; Zugang oder Feed-Berechtigung prüfen.")
    if response.status_code==429:
        raise EquityUnavailable("IEX-Abfragelimit erreicht; bitte später erneut prüfen.")
    response.raise_for_status()
    payload=response.json()
    if not isinstance(payload,dict):
        raise ValueError("invalid response")
    return payload


def _bars(payload,symbol,history_end):
    batches=payload.get("bars")
    if not isinstance(batches,dict) or not isinstance(rows:=batches.get(symbol),list) or not rows or len(rows)>BARS_LIMIT:
        raise EquityUnavailable("Für dieses Symbol fehlen bestätigte IEX-Kerzen.")
    bars=[]
    known=set()
    for row in rows:
        try:
            date=_stamp(row["t"])
            if date in known:
                raise EquityUnavailable("IEX-Kerzen enthalten doppelte Zeitstempel.")
            known.add(date)
            close_time=date+timedelta(seconds=INTERVAL_SECONDS)
            if close_time>history_end:
                continue
            o,h,l,c,v=(_number(row[k],positive=k!="v") for k in ("o","h","l","c","v"))
            if h<max(o,c) or l>min(o,c):
                continue
            bars.append({"time":_iso(date),"open":o,"high":h,"low":l,"close":c,"volume":v})
        except (KeyError,ValueError,TypeError,OverflowError):
            continue
    bars.sort(key=lambda row: _stamp(row["time"]))
    if not bars:
        raise EquityUnavailable("Für dieses Symbol fehlen abgeschlossene IEX-Kerzen.")
    return bars[-96:]


async def fetch_equity(symbol: str, *, client=None, config: Config | None = None, now: datetime | None = None, price_only: bool = False):
    if symbol not in INSTRUMENTS:
        raise EquityUnavailable("US-Aktie bzw. US-ETF wird nicht unterstützt.")
    cfg=Config.from_env() if config is None else config
    if now is not None and (not isinstance(now,datetime) or now.tzinfo is None):
        raise ValueError("now must be timezone aware")
    current=now.astimezone(timezone.utc) if now is not None else datetime.now(timezone.utc)
    historical_end=current-HISTORY_DELAY
    async def get(url,params=None):
        return await transport.get(url, params=params, headers=cfg.headers(), timeout=7, follow_redirects=False)
    owns=client is None
    transport=client if client is not None else httpx.AsyncClient(timeout=7,follow_redirects=False)
    try:
        # The Basic plan may restrict the latest 15 minutes of historical
        # bars even while the latest-trades endpoint serves live IEX prints.
        trade_url=API+f"/{symbol}/trades/latest"
        if price_only:
            clock_response,trade_response=await asyncio.gather(get(CLOCK),get(trade_url,{"feed":"iex"}))
            bars_response=None
        else:
            clock_response,bars_response,trade_response=await asyncio.gather(
                get(CLOCK),
                get(API+"/bars", {"symbols":symbol,"feed":"iex","timeframe":"1Hour",
                    "start":_iso(historical_end-timedelta(days=35)),"end":_iso(historical_end),
                    "sort":"desc","adjustment":"raw","limit":BARS_LIMIT}),
                get(trade_url,{"feed":"iex"}),
            )
        clock=_json(clock_response)
        clock_ts=_stamp(clock.get("timestamp"))
        if abs((clock_ts-current).total_seconds())>60 or type(clock.get("is_open")) is not bool:
            raise EquityUnavailable("US-Börsenkalender liefert keinen verlässlichen Status.")
        local_clock=clock_ts.astimezone(NY)
        market_open=clock["is_open"] and local_clock.weekday()<5 and time(9,30)<=local_clock.time()<time(16)
        bars=_bars(_json(bars_response),symbol,historical_end) if bars_response is not None else []
        latest_payload=_json(trade_response)
        if latest_payload.get("symbol")!=symbol:
            raise EquityUnavailable("IEX-Antwort gehört nicht eindeutig zum gewählten Instrument.")
        trade=latest_payload.get("trade")
        if trade is None:
            if not bars:
                raise EquityUnavailable("Kein bestätigter IEX-Handel für dieses Symbol.")
            # No qualifying latest IEX print. Keep the actual last available
            # closed bar but never imply an official exchange closing price.
            observed_at=_stamp(bars[-1]["time"])+timedelta(seconds=INTERVAL_SECONDS)
            price=bars[-1]["close"]
            mark_kind="historic_iex_bar"
        else:
            observed_at=_stamp(trade["t"])
            price=_number(trade["p"])
            mark_kind="last_iex_trade"
        age=(current-observed_at).total_seconds()
        if age < -15 or age > 35*86400:
            raise EquityUnavailable("IEX-Kurszeit liegt außerhalb des prüfbaren Zeitfensters.")
        fresh=bool(market_open and mark_kind=="last_iex_trade" and age<=MAX_QUOTE_SECONDS)
        price_status=("live_single_venue" if fresh else
                      "market_closed" if not market_open else
                      "historic" if mark_kind=="historic_iex_bar" else "stale")
        asset_class,label=INSTRUMENTS[symbol]
        return {"symbol":symbol,"name":label,"price":price,"currency":"USD","as_of":_iso(observed_at),
                "source":SOURCE,"source_url":DOCS,"calendar_url":CLOCK_DOCS,"candles":bars,
                "asset_class":asset_class,"bar_interval_seconds":INTERVAL_SECONDS,"market_open":market_open,
                "market_calendar":"US equities regular session (Alpaca paper clock)",
                "fresh":fresh,"price_status":price_status,"price_kind":mark_kind,"venue":"IEX",
                "feed_coverage":"single_venue","verified":True,"tradable":False,"display_only":True}
    except EquityUnavailable:
        raise
    except (httpx.HTTPError,ValueError,KeyError,TypeError,OverflowError, OSError):
        # Do not leak credentials, response body or transport diagnostics.
        raise EquityUnavailable("IEX-Kursquelle oder US-Börsenkalender ist momentan nicht verlässlich erreichbar.") from None
    finally:
        if owns: await transport.aclose()
