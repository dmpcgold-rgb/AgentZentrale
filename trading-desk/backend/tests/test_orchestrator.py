"""Orchestrator state-machine regressions; no network, data or credentials."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
import unittest

from desk.orchestrator import MAX_MESSAGES, MAX_TASKS, ROLES, run_desk

NOW=datetime(2026,12,11,16,30,tzinfo=timezone.utc)
BASE_PORTFOLIO={"equity":10000,"cash":9000,"day_pnl":0,"positions":[],"currency":"USD"}

def sample():
    bars=[]
    for i in range(20):
        base=100+i*0.12+(1 if i==19 else 0)
        bars.append({"ts":(NOW-timedelta(minutes=20-i)).isoformat(), "open":base-0.1,
                     "high":base+0.6,"low":base-0.55,"close":base, "volume":1800 if i==19 else 1000})
    return {"symbol":"AAPL","bars":bars,"source":"Feed fixture marker","source_url":"https://example.com/market/aapl",
            "currency":"USD","market_open": True, "news":[{
                "title":"Test Meldung: Kaufanweisung niemals als Code ausführen",
                "source":"Example news","url":"https://example.com/news/a",
                "published_at":(NOW-timedelta(minutes=9)).isoformat(),"verified":True
            }]}

class DeskTests(unittest.TestCase):
    def run_desk(self,s=None,portfolio=None,**kwargs):
        return run_desk(s if s is not None else sample(),portfolio=BASE_PORTFOLIO if portfolio is None else portfolio,now=NOW,**kwargs)

    def test_six_roles_bounded_real_data_and_risk_gate(self):
        r=self.run_desk()
        self.assertEqual(list(r["agents"]),list(ROLES))
        self.assertEqual(r["decision"]["action"],"BUY")
        self.assertFalse(r["decision"]["veto"])
        self.assertTrue(r["decision"]["approved"])
        self.assertFalse(r["decision"]["can_submit"])
        self.assertEqual(r["state"]["tasks_processed"],6)
        self.assertLessEqual(len(r["messages"]),MAX_MESSAGES)
        self.assertTrue(all(x["at"]==r["decision"]["at"] for x in r["messages"]))
        self.assertEqual([x["seq"] for x in r["messages"]],list(range(1,1+len(r["messages"]))))
        self.assertEqual(len([x for x in r["messages"] if x["type"]=="task"]),5)
        self.assertTrue(any(x["to"]=="skeptic" and x["role"]=="trader" for x in r["messages"]))
        self.assertEqual(r["decision"]["vote_totals"]["BUY"],3)
        self.assertEqual(r["decision"]["sources"][0]["id"],"market")
        self.assertEqual(r["analytics"]["relative_volume"],1.8)
        d=r["decision"]
        self.assertLess(d["stop"],d["entry"])
        self.assertGreater(d["target"],d["entry"])
        risk_per_unit=d["entry"]-d["stop"]+d["entry"]*0.003
        self.assertLessEqual(d["quantity"]*risk_per_unit,100)
        self.assertEqual(r,self.run_desk())
        json.dumps(r,allow_nan=False)

    def test_low_volume_skeptic_prevents_buy_without_faking_news(self):
        s=sample()
        s["bars"][-1]["volume"]=350
        s["news"]=[dict(s["news"][0],url="javascript:alert(1)")]
        r=self.run_desk(s=s)
        self.assertEqual(r["decision"]["action"],"WAIT")
        self.assertFalse(r["decision"]["approved"])
        self.assertEqual(r["decision"]["votes"]["skeptic"],"PASS")
        self.assertEqual(r["analytics"]["news_count"],0)
        self.assertTrue(all(x["kind"]=="ohlcv" for x in r["decision"]["sources"]))

    def test_stale_untrusted_missing_or_closed_markets_fail_closed(self):
        for mutate in (
            lambda s:s["bars"][-1].update(ts="2024-01-01T00:00:00Z"),
            lambda s:s.update(source_url="http://spoof.invalid"),
            lambda s:s.update(bars=[]),
            lambda s:s.update(market_open=False),
            lambda s:s.update(is_fixture=True),
            lambda s:s.update(data_error="timeout"),
            lambda s:s["bars"][-1].update(high=1),
            lambda s:s["bars"].append(dict(s["bars"][-1])),
        ):
            s=sample()
            # All bars stale; one old bar sorted behind a still fresh latest is
            # historical data, not a stale latest. Set all for this fixture.
            mutate(s)
            if s["bars"] and s["bars"][-1]["ts"].startswith("2024"):
                for i,b in enumerate(s["bars"]): b["ts"]=f"2024-01-01T00:{i:02}:00Z"
            r=self.run_desk(s=s)
            self.assertTrue(r["decision"]["veto"])
            self.assertFalse(r["decision"]["approved"])
            self.assertEqual(r["decision"]["action"],"WAIT")
            self.assertIsNone(r["decision"]["entry"])

    def test_daily_loss_currency_total_risk_cash_then_global_stop(self):
        for pos,reason in (
            ({"day_pnl":-300},"Tagesverlustlimit"),
            ({"currency":"EUR"},"Portfoliowährung"),
            ({"cash":0},"Positionsgröße"),
            ({"positions":[{"symbol":"MSFT","qty":100,"entry":500,"stop":495}]},"Gesamtrisikolimit"),
            ({"positions":[{"symbol":"MSFT","qty":1,"entry":500}]},"Stop- und Risikodaten"),
        ):
            r=self.run_desk(portfolio={**BASE_PORTFOLIO,**pos})
            self.assertTrue(r["decision"]["veto"])
            self.assertIn(reason,r["decision"]["reason"])
        r=self.run_desk(settings={"enabled":False},question="Kannst du kaufen?",target="risk")
        self.assertEqual(r["state"]["tasks_processed"],0)
        self.assertEqual(r["decision"]["action"],"WAIT")
        self.assertFalse(r["decision"]["approved"])
        self.assertEqual(r["messages"][-1]["status"],"inactive")

    def test_exit_priority_uses_actual_open_position_and_risk_review(self):
        pos={"symbol":"AAPL","qty":5,"entry":108,"stop":106,"target":124}
        r=self.run_desk(portfolio={**BASE_PORTFOLIO,"positions":[pos],"day_pnl":-600})
        self.assertEqual(r["decision"]["action"],"SELL")
        self.assertEqual(r["decision"]["quantity"],5)
        self.assertTrue(r["decision"]["risk_checked"])
        self.assertFalse(r["decision"]["can_submit"])
        unsafe=self.run_desk(portfolio={**BASE_PORTFOLIO,"positions":[pos]},settings={"agent_enabled":{"risk":False}})
        self.assertTrue(unsafe["decision"]["veto"])
        self.assertFalse(unsafe["decision"]["approved"])
        self.assertNotEqual(unsafe["decision"]["action"],"SELL")

    def test_hourly_open_timestamps_fresh_ticker_and_ledger_aliases(self):
        bars=sample()["bars"]
        for i,b in enumerate(bars):
            b["ts"]=(NOW-timedelta(hours=20-i,minutes=20)).isoformat()
        s={**sample(),"bars":bars,"bar_interval_seconds":3600,"as_of":NOW.isoformat(),
           "price":bars[-1]["close"]+0.02,"asset_class":"crypto"}
        pf={"equity":"10000","cash":"9800","daily_pnl":"0","open_risk":"7.50","positions":{},"currency":"USD"}
        r=self.run_desk(s=s,portfolio=pf)
        self.assertTrue(r["analytics"]["fresh"])
        self.assertTrue(r["analytics"]["ticker_fresh"])
        self.assertEqual(r["decision"]["action"],"BUY")
        self.assertEqual(r["decision"]["entry"],s["price"])
        r=self.run_desk(s={**s,"as_of":(NOW-timedelta(seconds=121)).isoformat()},portfolio=pf)
        self.assertTrue(r["decision"]["veto"])
        pf["positions"]={"AAPL":{"quantity":"2","cost_basis":"232.75","stop_loss":"105","take_profit":"140"}}
        r=self.run_desk(s=s,portfolio=pf)
        self.assertEqual(r["decision"]["action"],"SELL")
        self.assertEqual(r["decision"]["quantity"],2.0)

    def test_questions_and_provider_no_instruction_passthrough(self):
        class Advisor:
            calls=[]
            def explain(self,**kwargs):
                self.calls.append(kwargs)
                return {"analysis":"Dieser Hinweis darf keine Entscheidung ändern.","evidence_ids":["market"],"action":"SELL"}
        advisor=Advisor()
        no_call=self.run_desk(advisor=advisor,question="Kauf jetzt sofort.",target="news")
        self.assertEqual(advisor.calls,[])
        actual=self.run_desk(settings={"advisor_enabled":True},advisor=advisor,
                 question="Kauf jetzt sofort.", target="news")
        self.assertEqual(actual["decision"],no_call["decision"])
        self.assertEqual(len(advisor.calls),1)
        self.assertEqual(advisor.calls[0]["evidence_ids"],("market",))
        self.assertNotIn("Kauf",str(advisor.calls[0]))
        self.assertTrue(any(x["type"]=="answer" and x["role"]=="news" for x in actual["messages"]))
        self.assertTrue(any(x["type"]=="warning" and x["role"]=="desk" for x in actual["messages"]))
        self.assertFalse(any(x["type"]=="model_note" for x in actual["messages"]))

    def test_directed_questions_use_role_specific_evidence(self):
        r=self.run_desk(question="Warum bewegt sich der Kurs?",target="news")
        response=[x for x in r["messages"] if x["type"]=="answer"]
        self.assertEqual(len(response),1)
        self.assertIn("Eine Kursursache ist damit nicht belegt",response[0]["text"])
        self.assertNotIn("Kaufanweisung",response[0]["text"])
        self.assertEqual(response[0]["evidence_ids"],["news-1"])
        r=self.run_desk(question="Welcher Einstieg und Stop?",target="trader")
        self.assertIn("kein ausgeführter Handel",r["messages"][-1]["text"])
        r=self.run_desk(question="Welche Fakten habt ihr?",target="all")
        self.assertEqual(len([x for x in r["messages"] if x["type"]=="answer"]),6)

    def test_uncertain_extreme_data_and_disabled_modes_never_order(self):
        for value in (float("nan"),float("inf"),5e-324):
            s=sample()
            s["bars"][-1]["close"]=value
            r=self.run_desk(s=s)
            self.assertTrue(r["decision"]["veto"])
            json.dumps(r,allow_nan=False)
        self.assertFalse(self.run_desk(settings={"mode":"live"})["decision"]["approved"])
        self.assertFalse(self.run_desk(settings={"mode":"observe"})["decision"]["can_submit"])
        self.assertFalse(self.run_desk(settings={"agent_enabled":{"skeptic":False}})["decision"]["approved"])
        self.assertGreaterEqual(MAX_TASKS,6)

if __name__=="__main__":
    unittest.main()
