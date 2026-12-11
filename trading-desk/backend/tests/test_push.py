import asyncio
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest

from fastapi.testclient import TestClient
from desk.api import create_app
from desk.push import Push, Gone, Retry
from desk.store import Store, encode
from test_api import TOKEN, AUTH, good

DEVICE="fcm:android-test-registration-token-fake-only_0123456789"

class Sender:
    def __init__(self): self.calls=[]; self.failure=None
    def send(self,token,kind):
        self.calls.append([token,kind])
        if self.failure: raise self.failure()

class TestPush(unittest.TestCase):
    def setUp(self):
        path=tempfile.TemporaryDirectory()
        self.addCleanup(path.cleanup)
        self.store=Store(str(Path(path.name)/"db"),b"1"*32)
        self.sender=Sender()
        self.push=Push(self.store,self.sender)

    def test_auth_consent_encrypted_reg_retry_dedupe_and_unregister(self):
        with TestClient(create_app(self.store,TOKEN,provider=good,worker=False,push=self.push)) as c:
            reg="/v1/desk/push/devices"
            test="/v1/desk/push/test"
            payload={"token":DEVICE}
            self.assertEqual(c.post(reg,json=payload).status_code,401)
            self.assertEqual(c.post(test,headers=AUTH,json=payload).status_code,409)
            self.assertEqual(c.post(reg,headers=AUTH,json=payload).status_code,200)
            self.assertNotIn(DEVICE,encode(self.store.snapshot()))
            self.assertEqual(c.post(test,headers=AUTH,json=payload).json()["status"],"queued")
            self.assertEqual(c.post(test,headers=AUTH,json=payload).status_code,429)
            self.sender.failure=Retry
            asyncio.run(self.push.once())
            self.assertEqual(len(self.store.snapshot()["push_outbox"]),1)
            with self.store.transaction() as tx:
                for job in tx.state["push_outbox"].values():job["next"]=0
            self.sender.failure=None
            asyncio.run(self.push.once())
            self.assertEqual(self.sender.calls,[[DEVICE,"test"],[DEVICE,"test"]])
            self.assertEqual(len(self.store.snapshot()["push_outbox"]),0)
            self.assertIn("push.accepted_by_fcm",[v["type"] for v in self.store.events(0)])
            self.assertNotIn(DEVICE,encode(self.store.events(0)))
            self.assertEqual(c.request("DELETE",reg,headers=AUTH,json=payload).json()["registered"],False)
            self.assertEqual(c.post(test,headers=AUTH,json=payload).status_code,409)

    def test_disable_and_drop_unregistered(self):
        with TestClient(create_app(self.store,TOKEN,provider=good,worker=False)) as c:
            self.assertEqual(c.post("/v1/desk/push/devices",headers=AUTH,json={"token":DEVICE}).status_code,503)
        self.push.register(DEVICE)
        with self.store.transaction() as tx:
            self.assertEqual(self.push.queue(tx,"paper",dedupe="paper-ETH-USD"),1)
            self.assertEqual(self.push.queue(tx,"paper",dedupe="paper-ETH-USD"),0)
        self.sender.failure=Gone
        asyncio.run(self.push.once())
        self.assertFalse(self.push.status(DEVICE)["registered"])
