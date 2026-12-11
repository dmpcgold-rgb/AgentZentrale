"""Optional Claude explanations. No tools, no order access, disabled by default."""
from datetime import datetime, timezone
from decimal import Decimal, ROUND_CEILING
import hashlib
import json
import os

import httpx
from .store import encode

SCHEMA={"type":"object","properties":{"analysis":{"type":"string"},
    "evidence_ids":{"type":"array","items":{"type":"string"}}},
    "required":["analysis","evidence_ids"],"additionalProperties":False}
URL="https://api.anthropic.com/v1/messages"

def micro(rate, amount):
    return int((Decimal(str(rate))*amount).to_integral_value(rounding=ROUND_CEILING))

class Claude:
    def __init__(self, *, store, key, model, input_rate, output_rate, daily, monthly, client=None):
        self.store,self.key,self.model=store,key,model
        self.input_rate,self.output_rate=Decimal(input_rate),Decimal(output_rate)
        self.daily,self.monthly=micro(daily,10**6),micro(monthly,10**6)
        if min(self.input_rate,self.output_rate,self.daily,self.monthly)<=0 or not key or not model.startswith("claude-"):
            raise ValueError("Claude erfordert explizite Budgets und Preisobergrenzen.")
        self.client=client

    def advisor(self, request_id, config):
        return Advisor(self, request_id, config)

    def options(self):
        return dict(paid_enabled=True,model=self.model,day_usd=self.daily/1e6,month_usd=self.monthly/1e6)

class Advisor:
    def __init__(self, api, request_id, config):
        self.api,self.request_id,self.config=api,request_id,config

    def explain(self, *, role, facts, evidence_ids):
        a,c=self.api,self.config
        role_cap=micro(c["budget_daily_usd"],10**6)
        if role_cap<=0 or c["model"]!=a.model: raise ValueError("Rollenbudget oder Modell nicht freigegeben.")
        prompt = ("Formuliere eine kurze zusätzliche technische Erläuterung auf Deutsch. "
                  "Zitiere vorhandene Beleg-IDs. Keine Zahl hinzufügen, keine Empfehlung, keine Order. "
                  + c["system_prompt"])
        payload=dict(model=a.model,max_tokens=c["max_tokens"],system=prompt,
                     messages=[{"role":"user","content":encode({"rolle":role,"messwerte":facts,"beleg_ids":evidence_ids})}],
                     output_config={"format":{"type":"json_schema","schema":SCHEMA}})
        # Conservative bound: every serialized byte plus protocol overhead priced as input token.
        reserve=micro(a.input_rate,len(encode(payload).encode())+2048)+micro(a.output_rate,c["max_tokens"])
        stamp=datetime.now(timezone.utc).isoformat()
        day,month=stamp[:10],stamp[:7]
        ident=hashlib.sha256(encode([self.request_id,role,a.model]).encode()).hexdigest()
        cache_id=hashlib.sha256(encode(payload).encode()).hexdigest()
        with a.store.transaction() as tx:
            ledger=tx.state.setdefault("ai_ledger",{})
            ledger_copy=list(ledger.items())
            for k,v in ledger_copy:
                if v["at"][:7] < month: del ledger[k]
            if ident in ledger:
                entry=ledger[ident]
                if "result" in entry:return entry["result"]
                raise ValueError("Nicht erfolgreich abgerechnete Anfrage wird nicht wiederholt.")
            for v in ledger.values():
                if v["at"][:10]==day and v["cache_id"]==cache_id and "result" in v:
                    return v["result"]
            used=[sum(v["micro"] for v in ledger.values()),
                  sum(v["micro"] for v in ledger.values() if v["at"][:10]==day),
                  sum(v["micro"] for v in ledger.values() if v["at"][:10]==day and v["role"]==role)]
            if tx.state.get("ai_cost_stop") or len(ledger)>=5000 or any(u+reserve>cap for u,cap in zip(used,(a.monthly,a.daily,role_cap))):
                raise ValueError("KI-Budgetgrenze erreicht.")
            ledger[ident]=dict(at=stamp,role=role,micro=reserve,tokens=0,cache_id=cache_id,status="reserved")
        client=a.client or httpx.Client(timeout=12,follow_redirects=False)
        try:
            r=client.post(URL,headers={"x-api-key":a.key,"anthropic-version":"2026-10-21"},json=payload)
            r.raise_for_status()
            raw=r.json()
            if raw.get("stop_reason")!="end_turn": raise ValueError("Unvollständige Modellantwort")
            usage=raw["usage"]
            ip,op=usage["input_tokens"],usage["output_tokens"]
            if type(ip) is not int or type(op) is not int or min(ip,op)<0: raise ValueError("Ungültige Tokenzahl")
            actual=micro(a.input_rate,ip)+micro(a.output_rate,op)
            result=json.loads(next(block["text"] for block in raw["content"] if block["type"]=="text"))
            valid=isinstance(result,dict) and set(result)=={"analysis","evidence_ids"} and (
                isinstance(result["analysis"],str) and 0<len(result["analysis"])<=420 and
                isinstance(result["evidence_ids"],list) and 0<len(result["evidence_ids"])<=len(evidence_ids) and
                all(i in evidence_ids for i in result["evidence_ids"]))
            with a.store.transaction() as tx:
                v=tx.state["ai_ledger"][ident]
                if actual>reserve or op>c["max_tokens"]: tx.state["ai_cost_stop"]=True
                v.update(micro=actual,tokens=ip+op,status="settled")
                if valid and not tx.state.get("ai_cost_stop"): v["result"]=result
                tx.event("ai.cost",role,{"usd":actual/1e6,"tokens":ip+op,"verified":valid},"done")
                if "result" in v:return v["result"]
            raise ValueError("Modellergebnis nicht freigegeben.")
        finally:
            if a.client is None: client.close()

def costs(state, model):
    stamp=datetime.now(timezone.utc).isoformat()
    def summary(values):
        rows=list(values)
        return dict(usd=sum(v["micro"] for v in rows if v["status"]=="settled")/1e6,
                    reserved_usd=sum(v["micro"] for v in rows if v["status"]!="settled")/1e6,
                    tokens=sum(v["tokens"] for v in rows),
                    calls=len(rows))
    records=[v for v in state.get("ai_ledger",{}).values() if v["at"][:7]==stamp[:7]]
    today=summary(v for v in records if v["at"][:10]==stamp[:10])
    return {**summary(records),"today":today,"month":summary(records),
            "agents":{rid:summary(v for v in records if v["role"]==rid) for rid in state.get("configs",{})},
            "limits":model.options() if model else {"paid_enabled":False},"halted":bool(state.get("ai_cost_stop")),
            "server_usd":None}

def from_env(store, secret):
    if os.getenv("DESK_ENABLE_PAID_CLAUDE")!="true": return None
    return Claude(store=store,key=secret("ANTHROPIC_API_KEY"),model=os.environ["DESK_CLAUDE_MODEL"],
            input_rate=os.environ["DESK_CLAUDE_INPUT_USD_PER_M"],
            output_rate=os.environ["DESK_CLAUDE_OUTPUT_USD_PER_M"],
            daily=os.environ["DESK_CLAUDE_DAY_USD"],monthly=os.environ["DESK_CLAUDE_MONTH_USD"])
