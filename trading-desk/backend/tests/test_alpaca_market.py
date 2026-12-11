import unittest
from datetime import datetime, timedelta, timezone
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch
import httpx
from desk.alpaca_market import CLOCK, Config, EquityUnavailable, fetch_equity
from desk.market import DataUnavailable, fetch_quote

CFG=Config("fake-key-id","fake-secret")
FRIDAY=datetime(2026,12,11,15,0,tzinfo=timezone.utc)

def stub(symbol, now, *, is_open=True, print_age=40, trade=True, wrong_symbol=False, status_trade=200, timestamp_age=0):
    calls=[]
    def f(req):
        calls.append(req)
        assert req.headers["APCA-API-KEY-ID"]=="fake-key-id"
        assert req.headers["APCA-API-SECRET-KEY"]=="fake-secret"
        assert req.method=="GET"
        if str(req.url)==CLOCK:
            return httpx.Response(200,json={"timestamp":(now-timedelta(seconds=timestamp_age)).isoformat(),"is_open":is_open})
        assert req.url.host=="data.alpaca.markets"
        assert req.url.params["feed"]=="iex"
        if req.url.path.endswith("/trades/latest"):
            assert req.url.path==f"/v2/stocks/{symbol}/trades/latest"
            return httpx.Response(status_trade,json={
                "trade":{"p":108,"t":(now-timedelta(seconds=print_age)).isoformat()} if trade else None,
                "symbol": "SPOOF" if wrong_symbol else symbol})
        assert req.url.path=="/v2/stocks/bars"
        assert req.url.params["symbols"]==symbol
        assert req.url.params["adjustment"]=="raw"
        assert datetime.fromisoformat(req.url.params["end"])==now-timedelta(minutes=16)
        rows=[{"t":(now-timedelta(hours=h)).isoformat(),"o":104,"h":110,"l":100,"c":107,"v":1000} for h in range(50)]
        return httpx.Response(200,json={"bars":{symbol:rows}})
    return httpx.MockTransport(f),calls

class EquityTest(IsolatedAsyncioTestCase):
    async def quote(self,symbol,now=FRIDAY,**kwargs):
        transport,calls=stub(symbol,now,**kwargs)
        async with httpx.AsyncClient(transport=transport, follow_redirects=True) as client:
            return await fetch_equity(symbol,config=CFG,client=client,now=now),calls

    async def test_stock_and_etf_same_authenticated_feed_but_distinct_kind(self):
        for symbol,group in [("AAPL","stock"),("SPY","etf"),("NVDA","stock"),("QQQ","etf")]:
            quote,calls=await self.quote(symbol)
            self.assertEqual(len(calls),3)
            self.assertEqual(quote["symbol"],symbol)
            self.assertEqual(quote["asset_class"],group)
            self.assertEqual(quote["feed_coverage"],"single_venue")
            self.assertTrue(quote["market_open"])
            self.assertEqual(quote["price_status"],"live_single_venue")
            self.assertTrue(quote["fresh"])
            self.assertFalse(quote["tradable"])
            self.assertTrue(quote["display_only"])
            self.assertGreater(len(quote["candles"]),20)
            self.assertLess(datetime.fromisoformat(quote["candles"][-1]["time"]), FRIDAY-timedelta(hours=1))

    async def test_weekend_early_close_and_stale_open_never_look_live(self):
        q,_=await self.quote("MSFT",now=FRIDAY+timedelta(days=2))
        self.assertFalse(q["market_open"])
        self.assertFalse(q["fresh"])
        self.assertEqual(q["price_status"],"market_closed")
        q,_=await self.quote("SPY",is_open=False)
        self.assertEqual(q["price_status"],"market_closed")
        self.assertFalse(q["tradable"])
        q,_=await self.quote("NVDA",print_age=121)
        self.assertTrue(q["market_open"])
        self.assertFalse(q["fresh"])
        self.assertEqual(q["price_status"],"stale")

    async def test_missing_latest_trade_uses_genuine_historic_bar_without_faking_live(self):
        q,_=await self.quote("QQQ",trade=False)
        self.assertEqual(q["price"],107)
        self.assertEqual(q["price_kind"],"historic_iex_bar")
        self.assertEqual(q["price_status"],"historic")
        self.assertFalse(q["fresh"])

    async def test_unavailable_never_accepts_redirect_wrong_symbol_bad_clock(self):
        for options in ({"wrong_symbol":True},{"status_trade":403},{"status_trade":429},{"status_trade":302},{"timestamp_age":61}):
            with self.assertRaises(EquityUnavailable) as err:
                await self.quote("SPY",**options)
            self.assertNotIn(CFG.api_secret,str(err.exception))

    async def test_disabled_config_performs_no_network_and_bridges_error(self):
        def blocked(_): raise AssertionError("not allowed to request without explicit opt in")
        async with httpx.AsyncClient(transport=httpx.MockTransport(blocked)) as client:
            with patch.dict("os.environ",{},clear=True):
                with self.assertRaisesRegex(DataUnavailable,"nicht eingerichtet"):
                    await fetch_quote("QQQ",client)
                with self.assertRaisesRegex(DataUnavailable,"kein.*Kursanbindung"):
                    await fetch_quote("UNKNOWN",client)

class DeskEquityIntegration(unittest.TestCase):
    def test_closed_equity_observation_and_order_refusal(self):
        import asyncio
        from datetime import datetime, timedelta, timezone
        from pathlib import Path
        import tempfile
        from fastapi.testclient import TestClient
        from desk.api import create_app
        from desk.store import Store
        from test_api import TOKEN, AUTH, quote
        async def provider(symbol):
            q=quote(symbol)
            date=(datetime.now(timezone.utc)-timedelta(days=2)).isoformat()
            return dict(q,source="IEX fixture",asset_class="etf",as_of=date,fresh=False,market_open=False,
                        tradable=False,display_only=True,price_status="market_closed")
        with tempfile.TemporaryDirectory() as d:
            st=Store(str(Path(d)/"db"),b"1"*32)
            app=create_app(st,TOKEN,provider=provider,worker=False)
            app.state.desk.equity_feed=True
            with TestClient(app) as c:
                c.post("/v1/desk/control",headers=AUTH,json={"running":True})
                p={"symbol":"SPY","request_id":"observed-spy"}
                self.assertEqual(c.post("/v1/desk/paper/orders",headers=AUTH,json={**p,"side":"buy","quantity":1}).status_code,409)
                self.assertEqual(c.post("/v1/desk/analyses",headers=AUTH,json=p).status_code,200)
                asyncio.run(app.state.desk.process(*app.state.desk.next_job()))
                state=c.get("/v1/desk/state",headers=AUTH).json()
                self.assertEqual(state["quotes"][0]["price_status"],"market_closed")
                self.assertEqual(state["decision"]["verdict"],"WARTEN")
                self.assertFalse(state["decision"]["approved"])
                self.assertEqual(state["portfolio"]["positions"],{})
