from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import AsyncMock, patch

import os
import httpx
from fastapi.testclient import TestClient

from desk import market
from desk.api import Runtime, create_app
from desk.store import Store

TOKEN="desk-test-token-123456789012345"
AUTH={"Authorization":f"Bearer {TOKEN}"}

class RegionalTickTest(TestCase):
    def test_auth_catalog_and_display_tick_cache_without_jobs(self):
        value={"symbol":"BTC-USD","price":80,"currency":"USD","as_of":datetime.now(timezone.utc).isoformat(),
               "verified": True, "price_status":"live_single_venue", "market_open": True}
        fake=AsyncMock(return_value=value)
        with TemporaryDirectory() as d,patch.object(market,"fetch_display_tick",fake),patch.dict(os.environ,{"DESK_ALPACA_IEX_ENABLED":"0"}):
            with TestClient(create_app(Store(str(Path(d)/"desk.sqlite"),b"a"*32),TOKEN,worker=False)) as c:
                endpoint="/v1/desk/tick"
                self.assertEqual(c.get(endpoint,params={"symbol":"BTC-USD"}).status_code,401)
                s=c.get("/v1/desk/state",headers=AUTH).json()
                stocks=[i for i in s["instruments"] if "rank" in i]
                self.assertEqual(Counter(i["region"] for i in stocks),dict(usa=100,europe=100,asia=100))
                self.assertEqual(len({i["symbol"] for i in stocks}),300)
                self.assertTrue(all(not i["available"] for i in stocks))
                self.assertTrue(s["market_tick"])
                self.assertFalse(s["health"]["worker"])
                eu=next(i["symbol"] for i in stocks if i["region"]=="europe")
                self.assertEqual(c.get(endpoint,params={"symbol":eu},headers=AUTH).status_code,503)
                for _ in range(2):
                    self.assertEqual(c.get(endpoint,params={"symbol":"BTC-USD"},headers=AUTH).json(),value)
                fake.assert_awaited_once_with("BTC-USD")
                self.assertEqual(c.get("/v1/desk/state",headers=AUTH).json()["quotes"],[])
                self.assertEqual(c.get(endpoint,params={"symbol":"invalid"},headers=AUTH).status_code,404)

    def test_automatic_prune_does_not_remove_waiting_or_user_ids(self):
        stamp="2026-01-01T00:00:00+00:00"
        def row(kind,status):return dict(at=stamp,kind=kind,status=status)
        jobs={"old-auto":row("auto","done"),"waiting":row("auto","queued"),"user":row("chat","done")}
        Runtime.prune_finished_auto(jobs)
        self.assertEqual(set(jobs),{"waiting","user"})

class KrakenTickTest(__import__("unittest").IsolatedAsyncioTestCase):
    async def test_real_trade_timestamp_not_replaced_by_fetch_time(self):
        now=datetime.now(timezone.utc).timestamp()
        async def handler(req):
            self.assertEqual(req.url.path,"/0/public/Trades")
            self.assertEqual(req.url.params["pair"],"XBTUSD")
            return httpx.Response(200,json={"error":[],"result":{"XXBTZUSD":[[240,1,now-90]]}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            q=await market.fetch_display_tick("BTC-USD",client)
        self.assertEqual(q["price_status"],"stale")
        self.assertEqual(q["as_of"],market.iso(now-90))
