from pathlib import Path
import tempfile
import unittest
import httpx
from desk.claude import Claude,costs
from desk.store import Store

class CostTest(unittest.TestCase):
    def test_paid_explicit_budget_cached_idempotency_and_evidence(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(str(Path(folder)/"db"),b"b"*32)
            calls=[]
            def run(req):
                calls.append(req)
                return httpx.Response(200,json={"usage":{"input_tokens":100,"output_tokens":30},
                    "stop_reason":"end_turn","content":[{"type":"text","text":'{"analysis":"Volumen prüfen.","evidence_ids":["market"]}'}]})
            with httpx.Client(transport=httpx.MockTransport(run)) as client:
                a=Claude(store=store,key="fixture-only",model="claude-test",input_rate="3",output_rate="15",daily="1",monthly="10",client=client)
                c=dict(model=a.model,system_prompt="",max_tokens=80,budget_daily_usd=.01)
                params=dict(role="scanner",facts={"latest":100},evidence_ids=("market",))
                self.assertEqual(a.advisor("same",c).explain(**params)["evidence_ids"],["market"])
                a.advisor("same",c).explain(**params)
                a.advisor("cached",c).explain(**params)
                self.assertEqual(len(calls),1)
                self.assertNotIn(b"tools",calls[0].content)
                self.assertEqual(costs(store.snapshot(),a)["today"]["tokens"],130)
                with self.assertRaises(ValueError):
                    a.advisor("unfunded",{**c,"budget_daily_usd":.00001}).explain(**{**params,"facts":{"latest":95}})
                self.assertEqual(len(calls),1)
    def test_no_paid_client_constructed_by_default(self):
        from desk.claude import from_env
        from unittest.mock import patch
        with patch.dict("os.environ",{},clear=True):
            self.assertIsNone(from_env(None, lambda _: self.fail("Never read a secret with Claude off")))
