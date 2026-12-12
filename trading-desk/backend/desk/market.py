"""Public and documented Kraken spot market data. No order endpoints or credentials."""
from __future__ import annotations
import asyncio
from datetime import datetime, timezone
from math import isfinite
import httpx
from .alpaca_market import INSTRUMENTS, EquityUnavailable, fetch_equity

API = "https://api.kraken.com/0/public"
PAIRS = {"BTC-USD": ("XBTUSD", "XXBTZUSD"), "ETH-USD": ("ETHUSD", "XETHZUSD")}
COINS = tuple(PAIRS)
SYMBOLS = (*COINS, *INSTRUMENTS)
PROVIDER_DOCS = "https://docs.kraken.com/api-reference/market-data/get-ohlc-data"

class DataUnavailable(Exception):
    pass


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat()


def stamp(text):
    return datetime.fromisoformat(str(text).replace("Z", "+00:00")).astimezone(timezone.utc)


def number(value):
    n = float(value)
    if not isfinite(n):
        raise ValueError("nonfinite market number")
    return n


def data_rows(response, pair):
    response.raise_for_status()
    doc = response.json()
    if doc.get("error"):
        raise DataUnavailable("Kraken meldet einen Datenfehler.")
    result = doc["result"]
    rows = result.get(pair)
    if not isinstance(rows, list) or not rows:
        raise DataUnavailable("Die Daten gehören nicht eindeutig zum gewählten Instrument.")
    return rows


async def fetch_quote(symbol, client=None):
    if symbol in INSTRUMENTS:
        try:
            return await fetch_equity(symbol, client=client)
        except EquityUnavailable as error:
            raise DataUnavailable(str(error)) from None
    if symbol not in PAIRS:
        raise DataUnavailable("Für dieses Instrument ist keine geprüfte Kursanbindung aktiv.")
    query, key = PAIRS[symbol]
    owns = client is None
    client = client or httpx.AsyncClient(timeout=10, follow_redirects=False)
    try:
        tick, candles = await asyncio.gather(
            client.get(f"{API}/Trades", params={"pair":query,"count":20}),
            client.get(f"{API}/OHLC", params={"pair":query,"interval":60}),
        )
        data = max(data_rows(tick, key),key=lambda row:number(row[2]))
        price, timestamp = number(data[0]), number(data[2])
        now = datetime.now(timezone.utc).timestamp()
        if price <= 0 or now-timestamp < -15 or now-timestamp > 300:
            raise DataUnavailable("Kursdaten sind nicht aktuell genug.")
        output = []
        # Kraken documents the last candle as the still-open interval; don't use it.
        for sample in sorted(data_rows(candles,key), key=lambda row: row[0])[-97:-1]:
            t, op, hi, lo, cl, vw, vol, count = map(number, sample)
            if t + 3600 > now or lo <= 0 or hi < max(op, cl) or lo > min(op, cl) or vol < 0:
                continue
            output.append(dict(time=iso(t), open=op, high=hi, low=lo, close=cl, volume=vol))
        if not output:
            raise DataUnavailable("Keine bestätigten abgeschlossenen Kerzen.")
        return dict(symbol=symbol, price=price, currency="USD", as_of=iso(timestamp), source="Kraken Spot",
                    source_url=PROVIDER_DOCS, candles=output, asset_class="crypto", verified=True, tradable=True)
    except (httpx.HTTPError, KeyError, TypeError, ValueError, OverflowError) as e:
        raise DataUnavailable("Die Kursquelle ist derzeit nicht verlässlich erreichbar.") from e
    finally:
        if owns: await client.aclose()


async def fetch_display_tick(symbol, client=None):
    """Fetch a display-only recent print, independently of analysis jobs."""
    if symbol in INSTRUMENTS:
        from .alpaca_market import fetch_equity
        try:
            return await fetch_equity(symbol, client=client, price_only=True)
        except EquityUnavailable as error:
            raise DataUnavailable(str(error)) from None
    if symbol not in PAIRS:
        raise DataUnavailable("Für diese Börse ist kein Kursfeed verbunden.")
    pair, key = PAIRS[symbol]
    owns = client is None
    client = client or httpx.AsyncClient(timeout=5, follow_redirects=False)
    try:
        response = await client.get(f"{API}/Trades", params={"pair":pair,"count":5})
        tick = max(data_rows(response,key), key=lambda row:number(row[2]))
        price, timestamp = number(tick[0]), number(tick[2])
        age = datetime.now(timezone.utc).timestamp()-timestamp
        if price <= 0 or age < -15 or age > 86400:
            raise DataUnavailable("Kein bestätigter aktueller Kraken-Kurs.")
        return dict(symbol=symbol,price=price,currency="USD",as_of=iso(timestamp),
                    source="Kraken Spot",source_url="https://docs.kraken.com/api-reference/market-data/get-recent-trades",
                    asset_class="crypto",verified=True,market_open=True,display_only=True,
                    price_status="live_single_venue" if age<=30 else "stale")
    except (httpx.HTTPError,KeyError,IndexError,TypeError,ValueError,OverflowError):
        raise DataUnavailable("Kraken-Kursquelle ist derzeit nicht erreichbar.") from None
    finally:
        if owns: await client.aclose()
