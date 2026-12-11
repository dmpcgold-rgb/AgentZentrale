from datetime import datetime, timedelta, timezone
from pathlib import Path
import os
import tempfile
import time
import unittest
from fastapi.testclient import TestClient
from desk.api import create_app
from desk.market import DataUnavailable
from desk.store import Store

TOKEN = "fixture-test-key-long-enough-1111"
AUTH = {"Authorization": f"Bearer {TOKEN}"}

def quote(symbol):
    n = datetime.now(timezone.utc)
    bars = [{"time":(n-timedelta(hours=26-i)).isoformat(),
             "open": 100+i,"high": 103+i,"low":99+i,"close":102+i,"volume":100+i}
            for i in range(25)]
    return dict(symbol=symbol,price=125,currency="USD",as_of=n.isoformat(),source="Test only",
                source_url="https://example.com/fixture",candles=bars,asset_class="crypto",
                verified=True,tradable=True)

async def good(symbol):
    return quote(symbol)

def until(read, predicate):
    for _ in range(70):
        content = read()
        if predicate(content):
            return content
        time.sleep(0.1)
    raise AssertionError(content)

class APITest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = str(Path(self.temp.name) / "desk.sqlite")
        self.store = Store(self.path,b"a"*32)
    
    def test_auth_validation_and_no_live_route(self):
        with TestClient(create_app(self.store,TOKEN,worker=False)) as c:
            self.assertEqual(c.get("/health").status_code,200)
            self.assertEqual(c.get("/v1/desk/state").status_code,401)
            state = c.get("/v1/desk/state",headers=AUTH).json()
            self.assertEqual(state["mode"],"paper")
            self.assertFalse(state["running"])
            self.assertFalse(state["live_available"])
            self.assertEqual(len(state["agents"]),6)
            self.assertEqual(c.post("/v1/desk/control",headers=AUTH,json={"mode":"live"}).status_code,422)
            self.assertEqual(c.post("/v1/desk/live/orders",headers=AUTH,json={}).status_code,404)
            self.assertEqual(c.patch("/v1/desk/agents/risk",headers=AUTH,json={"permissions":["submit"]}).status_code,422)
    
    def test_real_worker_idempotency_chat_websocket_and_restart(self):
        with TestClient(create_app(self.store,TOKEN,provider=good)) as c:
            req = {"target":"scanner","request_id":"test-chat-001","text":"Wie war das Volumen?"}
            self.assertEqual(c.post("/v1/desk/chat",headers=AUTH,json=req).status_code,200)
            self.assertTrue(c.post("/v1/desk/chat",headers=AUTH,json=req).json()["duplicate"])
            self.assertEqual(c.post("/v1/desk/chat",headers=AUTH,json={**req,"text":"Anders"}).status_code,409)
            def get_events():
                return c.get("/v1/desk/events",headers=AUTH).json()["events"]
            events=until(get_events,lambda rows: any(e["type"]=="analysis.finished" for e in rows))
            self.assertTrue(any(e["actor"]=="scanner" and e["payload"].get("type")=="answer" for e in events))
            self.assertEqual(sum(e["actor"]=="user" and e["type"]=="desk.message" for e in events),1)
            with c.websocket_connect("/v1/desk/ws?after="+str(events[-2]["seq"]),headers=AUTH) as ws:
                self.assertEqual(ws.receive_json()["seq"],events[-1]["seq"])
            self.assertTrue(self.store.verify_journal()["ok"])
        self.assertIn("test-chat-001",Store(self.path,b"a"*32).snapshot()["jobs"])

    def test_unavailable_data_blocks_any_fill(self):
        async def fail(symbol):
            raise DataUnavailable("Kursquelle fehlt.")
        with TestClient(create_app(self.store,TOKEN,provider=fail)) as c:
            c.post("/v1/desk/control",headers=AUTH,json={"running":True})
            req={"symbol":"BTC-USD","request_id":"test-order-001","side":"buy","quantity":1}
            self.assertEqual(c.post("/v1/desk/paper/orders",headers=AUTH,json=req).status_code,200)
            until(self.store.snapshot,lambda s: s["jobs"].get(req["request_id"],{}).get("status")=="rejected")
            self.assertEqual(self.store.snapshot()["book"]["positions"],{})
            self.assertFalse(self.store.snapshot()["data_ok"]["BTC-USD"])
            c.post("/v1/desk/control",headers=AUTH,json={"running":False})
            self.assertEqual(c.post("/v1/desk/analyses",headers=AUTH,json={"symbol":"BTC-USD","request_id":"manual-after-stop"}).status_code,409)

@unittest.skipUnless(os.getenv("DESK_PG_TEST_URL"),"PostgreSQL CI service required")
class PostgresTest(unittest.TestCase):
    def test_worker_writes_postgres_and_validates_journal(self):
        store=Store(os.environ["DESK_PG_TEST_URL"],b"p"*32)
        with TestClient(create_app(store,TOKEN,provider=good,redis_url=os.environ.get("DESK_REDIS_TEST_URL"))) as c:
            r=c.post("/v1/desk/chat",headers=AUTH,json={"request_id":"postgres-chat-0001","text":"Wie ist der Kurs?","target":"scanner"})
            self.assertEqual(r.status_code,200)
            until(store.snapshot,lambda s: s["jobs"].get("postgres-chat-0001",{}).get("status")=="done")
            self.assertTrue(store.verify_journal()["ok"])
            self.assertEqual(store.snapshot()["mode"],"paper")
