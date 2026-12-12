"""Private, read-only market analysis and strictly simulated execution API."""
from __future__ import annotations

import asyncio
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from hmac import compare_digest
import os
import re
from time import monotonic
from typing import Literal
import uuid

from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field

from . import market
from .alpaca_market import INSTRUMENTS, EquityUnavailable, Config as EquityConfig, REGIONAL_ITEMS, REGIONAL_CATALOG, US_WATCH
from .claude import costs as model_costs
from .news import News
from .push import TOKEN_PATTERN
from .store import Store, now_iso, encode

ROLES = [
    ("scanner", "Scanner", "#3B82F6"), ("news", "News Analyst", "#D5A818"),
    ("trader", "Trader", "#15A89C"), ("skeptic", "Skeptiker", "#8B5CF6"),
    ("risk", "Risikomanager", "#64748B"), ("exit", "Exit Manager", "#EF4444"),
]
ROLE_IDS = {r[0] for r in ROLES}
ORDERS = re.compile(r"^[A-Za-z0-9._:-]{8,80}$")
AUTO_INTERVAL_SECONDS = 300
AUTO_RETENTION_SECONDS = 86_400
JOB_LIMIT = 1000
AUTO_JOB_LIMIT = 900
WORKER_HEARTBEAT_SECONDS = 60


def utc():
    return datetime.now(timezone.utc)


def expired(stamp, seconds, now=None):
    if not stamp:
        return True
    try:
        return ((now or utc()) - market.stamp(stamp)).total_seconds() >= seconds
    except (TypeError, ValueError, OverflowError):
        return True


def clock_config(rid):
    return {"enabled": True, "system_prompt": "", "model": "local-rules", "interval_seconds": 300,
            "max_tokens": 400, "budget_daily_usd": 0.0, "permissions": ["read_market", "analyze", "read_news"] if rid=="news" else ["read_market", "analyze"],
            "id": rid}


def fresh_state():
    from .paper import new_book
    return {"mode": "paper", "running": False, "generation": 0, "updated_at": now_iso(),
            "configs": {r: clock_config(r) for r in ROLE_IDS},
            "decisions": {}, "quotes": {}, "jobs": {}, "book": new_book(),
            "agent_runs": {}, "auto_paper_enabled": True, "last_auto": "", "data_ok": {}, "costs": {"tokens": 0, "usd": 0, "agents": {}}}


def ensure(tx):
    if not tx.state:
        tx.state.update(fresh_state())
    return tx.state


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Control(Strict):
    mode: Literal["paper", "observe"] | None = None
    running: bool | None = None


class Chat(Strict):
    target: str = "all"
    text: str = Field(min_length=1, max_length=1000)
    request_id: str = Field(pattern=ORDERS.pattern)


class Analysis(Strict):
    symbol: str = Field(min_length=1, max_length=16)
    request_id: str = Field(pattern=ORDERS.pattern)


class PaperOrder(Analysis):
    side: Literal["buy", "sell"]
    quantity: float = Field(gt=0, le=1_000_000, allow_inf_nan=False)
    stop: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    target: float | None = Field(default=None, gt=0, allow_inf_nan=False)


class Agent(Strict):
    enabled: bool | None = None
    model: str | None = Field(default=None, max_length=60, pattern=r"^[a-zA-Z0-9.:_-]+$")
    system_prompt: str | None = Field(default=None, max_length=3000)
    interval_seconds: int | None = Field(default=None, ge=60, le=86_400)
    max_tokens: int | None = Field(default=None, ge=64, le=1500)
    budget_daily_usd: float | None = Field(default=None, ge=0, le=100, allow_inf_nan=False)
    permissions: list[Literal["read_market", "analyze", "read_news"]] | None = Field(default=None, max_length=3)


class Device(Strict):
    token: str = Field(pattern=TOKEN_PATTERN)


class Runtime:
    def __init__(self, store, provider=market.fetch_quote, redis_url=None, claude=None, push=None):
        self.store, self.provider, self.redis_url = store, provider, redis_url
        self.claude = claude
        self.push = push
        try:
            self.equity_feed = EquityConfig.from_env() is not None
        except EquityUnavailable:
            self.equity_feed = False
        self.news = News() if provider is market.fetch_quote else None
        self.redis = None
        self.queue_ok = False
        self.worker_task = None
        self.worker_heartbeat = None
        self.worker_error = False
        self.active_job = None
        self.schedule_blocked = False
        with self.store.transaction() as tx:
            ensure(tx)

    async def open(self):
        if self.redis_url:
            from redis.asyncio import Redis
            self.redis = Redis.from_url(self.redis_url, encoding="utf-8", decode_responses=True,
                                       socket_timeout=5, socket_connect_timeout=5)
        self.worker_task = asyncio.create_task(self.loop())

    async def close(self):
        if self.worker_task:
            self.worker_task.cancel()
            try:
                await self.worker_task
            except asyncio.CancelledError:
                pass
        if self.redis:
            await self.redis.aclose()

    async def hint(self, key):
        if not self.redis:
            return
        try:
            await self.redis.lpush("agentzentrale:desk:v2:wake", key)
            await self.redis.ltrim("agentzentrale:desk:v2:wake", 0, 100)
            self.queue_ok = True
        except Exception:
            self.queue_ok = False

    def worker_healthy(self):
        return (self.worker_task is not None and not self.worker_task.done()
                and self.worker_heartbeat is not None and not self.worker_error
                and monotonic() - self.worker_heartbeat < WORKER_HEARTBEAT_SECONDS)

    @staticmethod
    def prune_finished_auto(jobs):
        # Auto keys are generated from UTC time buckets; the permanent journal
        # and paper ledger keep their history. Never evict unresolved or user jobs.
        for key, job in sorted(jobs.items(), key=lambda item: (item[1].get("at", ""), item[0])):
            if job["kind"] == "auto" and job["status"] in ("done", "rejected") and (
                    len(jobs) >= AUTO_JOB_LIMIT or expired(job["at"], AUTO_RETENTION_SECONDS)):
                del jobs[key]

    def enqueue(self, key, payload, kind):
        with self.store.transaction() as tx:
            s = ensure(tx)
            if key in s["jobs"]:
                old = s["jobs"][key]
                if old["payload"] != payload or old["kind"] != kind:
                    raise HTTPException(409, "Anfrage-ID wurde bereits für andere Eingaben benutzt.")
                return {"request_id": key, "status": old["status"], "duplicate": True}
            if not s["running"] and kind != "chat":
                raise HTTPException(409, "Trading-Desk ist angehalten.")
            self.prune_finished_auto(s["jobs"])
            if len(s["jobs"]) >= (AUTO_JOB_LIMIT if kind == "auto" else JOB_LIMIT):
                raise HTTPException(503, "Aufgabenlimit erreicht.")
            job = {"kind": kind, "payload": payload, "at": now_iso(), "status": "queued",
                   "attempts": 0, "generation": s["generation"]}
            s["jobs"][key] = job
            tx.event(kind + ".queued", "user" if kind != "auto" else "system", dict(payload, request_id=key), "queued")
            return {"request_id": key, "status": "queued", "duplicate": False}

    def next_job(self):
        with self.store.transaction() as tx:
            s = ensure(tx)
            # JSONB object order is not FIFO. Run manual work before scheduled scans.
            ordered = sorted(s["jobs"].items(), key=lambda item: (item[1]["kind"] == "auto", item[1]["at"], item[0]))
            for key, job in ordered:
                if job["status"] == "working" and expired(job.get("claimed_at"), 180):
                    job["status"] = "queued" if job["attempts"] < 3 else "rejected"
                if job["status"] != "queued" or (not s["running"] and job["kind"] != "chat"):
                    continue
                if job["generation"] != s["generation"] and job["kind"] != "chat":
                    job["status"] = "rejected"
                    tx.event("job.canceled", "system", {"request_id": key}, "canceled")
                    continue
                job.update(status="working", claimed_at=now_iso(), attempts=job["attempts"] + 1, lease=uuid.uuid4().hex)
                tx.event("job.started", "system", {"request_id": key}, "working")
                return key, dict(job)
        return None

    def current(self, tx, key, job):
        s = ensure(tx)
        j = s["jobs"].get(key)
        if not j or j.get("lease") != job["lease"] or j["status"] != "working":
            return None
        if job["kind"] != "chat" and (not s["running"] or s["generation"] != job["generation"]):
            j["status"] = "rejected"
            tx.event("job.canceled", "system", {"request_id": key}, "canceled")
            return None
        return s, j

    async def process(self, key, job):
        from .orchestrator import run_desk
        from .paper import PaperVeto, execute, exit_orders, mark, metrics
        s = self.store.snapshot()
        payload = job["payload"]
        symbol = payload.get("symbol") or next((i for i in reversed(s["quotes"]) if i in market.COINS), market.COINS[0])
        target = payload.get("target")
        now = utc()
        try:
            quote = s["quotes"].get(symbol) if job["kind"] == "chat" else None
            equity = symbol in INSTRUMENTS
            if not quote or expired(quote.get("as_of"), 300, now):
                quote = await self.provider(symbol)
            if (not quote.get("verified") or quote.get("symbol") != symbol
                or (not equity and expired(quote.get("as_of"), 300, now))
                or (equity and (quote.get("tradable") is not False or quote.get("display_only") is not True))):
                raise market.DataUnavailable("Kursquelle ist veraltet oder nicht eindeutig.")
            marks = {**s["quotes"], symbol: quote}
            pf = metrics(s["book"], self.paper_quotes(marks), now=now)
            snapshot = {**quote, "bars": [dict(row, ts=row["time"]) for row in quote["candles"]],
                        "bar_interval_seconds": quote.get("bar_interval_seconds", 3600),
                        "market_open": quote.get("market_open",quote.get("asset_class") == "crypto"), "news": quote.get("news", [])}
            config = s["configs"].get(target,{})
            advisor = self.claude.advisor(key,config) if (self.claude and job["kind"] == "chat"
                and config.get("model") == self.claude.model and config.get("budget_daily_usd",0)>0) else None
            if self.news and s["configs"]["news"]["enabled"] and "read_news" in s["configs"]["news"]["permissions"]:
                snapshot["news"] = await self.news.get()
            report = await asyncio.to_thread(run_desk,snapshot, portfolio=self.role_portfolio(pf), now=now,
                              settings={"mode": s["mode"], "enabled": s["running"] or job["kind"] == "chat",
                                        "advisor_enabled": advisor is not None,
                                        "agent_enabled": {k:v["enabled"] and "read_market" in v["permissions"]
                                                          and "analyze" in v["permissions"] for k,v in s["configs"].items()}},
                              question=payload.get("text"), target=target,advisor=advisor)
        except market.DataUnavailable as e:
            with self.store.transaction() as tx:
                result = self.current(tx, key, job)
                if result:
                    state, current = result
                    old=state["data_ok"].get(symbol)
                    state["data_ok"][symbol] = False
                    if self.push and old is True and current["kind"] != "chat":
                        self.push.queue(tx,"data",dedupe="data-"+symbol)
                    state["updated_at"] = now_iso()
                    current["status"] = "rejected"
                    tx.event("data.unavailable", "scanner", {"text": str(e), "symbol": symbol, "request_id": key}, "blocked")
            return
        with self.store.transaction() as tx:
            result = self.current(tx, key, job)
            if not result:
                return
            s, current = result
            s["quotes"][symbol] = quote
            s["data_ok"][symbol] = True
            s["updated_at"] = now_iso()
            decision = self.format_decision(report.get("decision") or {}, symbol)
            if equity:
                decision.update(verdict="WARTEN",approved=False,entry=None,stop=None,target=None,rr=None,
                   reason="US-Aktie bzw. US-ETF wird am IEX-Kursfeed nur beobachtet. Kein Handelsauftrag.")
            previous=s["decisions"].get(symbol,{})
            s["decisions"][symbol] = decision
            if (self.push and job["kind"]=="auto" and decision["approved"]
                    and decision["verdict"]!=previous.get("verdict")):
                self.push.queue(tx,"signal",dedupe="signal-"+symbol)
            for role in report["agents"].values():
                if isinstance(role, dict) and (rid:=role.get("id")) in ROLE_IDS:
                    s["agent_runs"][rid] = dict(role, updated_at=s["updated_at"])
            for message in report.get("messages", [])[:40]:
                if isinstance(message, dict):
                    rid = message.get("agent_id")
                    tx.event("desk.message", rid if rid in ROLE_IDS | {"user"} else "system", message, message["status"])
            tx.event("analysis.finished", "system", {"request_id":key,"symbol":symbol,"decision":decision}, "done")
            if not equity and s["mode"] == "paper" and s["running"] and job["kind"] != "chat":
                marks = self.paper_quotes(s["quotes"])
                try:
                    s["book"] = mark(s["book"], marks, now=now)
                except PaperVeto:
                    pass
                if job["kind"] == "order":
                    orders = [dict(id=key, symbol=symbol, side=payload["side"],
                                   quantity=payload["quantity"], stop_loss=payload.get("stop"), take_profit=payload.get("target"))]
                else:
                    orders = exit_orders(s["book"], marks, now=now)
                    # Only a verified, unanimous non-veto desk suggestion can place a paper order.
                    raw = report.get("decision") or {}
                    if (job["kind"] == "auto" and s.get("auto_paper_enabled") is True
                            and decision["verdict"]=="KAUFEN" and decision["approved"] and raw.get("quantity")):
                        orders.append(dict(id=key+"-auto", symbol=symbol, side="buy", quantity=raw["quantity"],
                                           stop_loss=raw.get("stop"),take_profit=raw.get("target")))
                for order in orders:
                    try:
                        if order["side"] == "buy":
                            raw = report["decision"]
                            if (not decision["approved"] or decision["verdict"] != "KAUFEN"
                                    or order.get("stop_loss") != raw["stop"] or order.get("take_profit") != raw["target"]
                                    or float(order["quantity"]) > float(raw["quantity"] or 0)):
                                raise PaperVeto("desk_veto")
                        book, outcome = execute(s["book"], order, marks, now=now, data_ok=s["data_ok"].get(order["symbol"], False))
                        s["book"] = book
                        tx.event("paper.executed", "risk", outcome, "done")
                        if self.push:
                            self.push.queue(tx,"paper",dedupe="paper-"+order["symbol"])
                    except (PaperVeto, ValueError) as e:
                        tx.event("paper.veto", "risk", {"request_id": key, "reason": getattr(e,"code","validation")}, "blocked")
            current["status"] = "done"

    @staticmethod
    def paper_quotes(quotes):
        return {key: {**q, "at": q["as_of"]} for key,q in quotes.items() if key in market.COINS}

    @staticmethod
    def role_portfolio(pf):
        return {**pf, "positions": pf.get("positions", pf.get("open_positions", []))}

    @staticmethod
    def format_decision(raw, symbol):
        good = raw.get("veto") is False and raw.get("approved") is True and raw.get("risk_checked") is True
        return {"symbol":symbol,"verdict":{"BUY":"KAUFEN","SELL":"VERKAUFEN","WAIT":"WARTEN","PASS":"LASSEN"}.get(raw.get("action"),"WARTEN"),
                "approved":good,"as_of":raw.get("at") or now_iso(),"reason":raw.get("reason"),
                "opinions":raw.get("vote_details", []),"vote_totals":raw.get("vote_totals",{}),"sources":raw.get("sources", []),
                "uncertainties":raw.get("uncertainties", []),"entry":raw.get("entry"),"stop":raw.get("stop"),
                "target":raw.get("target"),"rr":raw.get("rr")}

    async def loop(self):
        while True:
            try:
                state = self.store.snapshot()
                self.worker_heartbeat = monotonic()
                self.worker_error = False
                if self.push:
                    await self.push.once()
                if state["running"] and expired(state.get("last_auto"), AUTO_INTERVAL_SECONDS):
                    minute = int(utc().timestamp()) // AUTO_INTERVAL_SECONDS
                    self.schedule_blocked = False
                    # Never enqueue the whole watchlist at once. US analysis depends on an
                    # authorized IEX feed; outside the scheduled local weekday window, skip it.
                    from .alpaca_market import NY
                    us = utc().astimezone(NY)
                    optional = (*US_WATCH, *(i for i in INSTRUMENTS if i not in US_WATCH))
                    us_window = us.weekday() < 5 and 570 <= us.hour*60 + us.minute < 960
                    # Saved round-robin cursor avoids recurring skips from weekend time buckets.
                    cursor = state.get("us_watch_cursor", 0)
                    add_us = self.equity_feed and us_window
                    symbols = (*market.COINS, optional[cursor % len(optional)]) if add_us else market.COINS
                    for symbol in symbols:
                        try:
                            result = self.enqueue(f"auto-{symbol}-{minute}", {"symbol":symbol}, "auto")
                        except HTTPException as error:
                            if error.status_code not in (409, 503):
                                raise
                            # A new pause or an already-full queue must not stop the consumer.
                            self.schedule_blocked = error.status_code == 503
                            break
                        if not result.get("duplicate"):
                            await self.hint(result["request_id"])
                    with self.store.transaction() as tx:
                        current=ensure(tx)
                        current["last_auto"] = now_iso()
                        if add_us and not self.schedule_blocked:
                            current["us_watch_cursor"] = (cursor+1)%len(optional)
                job = self.next_job()
                if job:
                    self.worker_heartbeat = monotonic()
                    self.active_job = job[1]
                    try:
                        await self.process(*job)
                    except Exception:
                        with self.store.transaction() as tx:
                            found = self.current(tx, *job)
                            if found:
                                found[1]["status"] = "rejected"
                                tx.event("job.failed","system",{"request_id":job[0],"text":"Analyse konnte nicht sicher abgeschlossen werden."},"blocked")
                    finally:
                        self.active_job = None
                    continue
                if self.redis:
                    try:
                        await self.redis.brpop("agentzentrale:desk:v2:wake",timeout=3)
                        self.queue_ok = True
                    except Exception:
                        self.queue_ok = False
                        await asyncio.sleep(3)
                else:
                    await asyncio.sleep(2)
            except asyncio.CancelledError:
                raise
            except Exception:
                self.worker_error = True
                await asyncio.sleep(3)


def create_app(store, token, *, provider=market.fetch_quote, redis_url=None, worker=True, claude=None, push=None):
    if len(token)<24:
        raise ValueError("DESK_TOKEN requires a server-generated long token")
    rt=Runtime(store,provider,redis_url,claude,push)

    @asynccontextmanager
    async def lifespan(app):
        if worker: await rt.open()
        try: yield
        finally:
            if worker: await rt.close()

    app=FastAPI(title="AgentZentrale Trading Desk",version="2.0",lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
    app.state.desk=rt

    def auth(authorization: str | None = Header(default=None)):
        if not compare_digest((authorization or "").encode(), ("Bearer "+token).encode()):
            raise HTTPException(401,"Nicht autorisiert.")

    @app.get("/health")
    async def health():
        store.snapshot()
        return {"ok":True}

    @app.get("/v1/desk/state", dependencies=[Depends(auth)])
    async def state():
        from .paper import metrics
        s=store.snapshot()
        worker_ok = rt.worker_healthy()
        pending = [job for job in s["jobs"].values() if job["status"] == "queued"
                   and (job["kind"] == "chat" or (s["running"] and job["generation"] == s["generation"]))]
        active = rt.active_job if worker_ok else None
        if active and active["kind"] != "chat" and active["generation"] != s["generation"]:
            active = None
        agents=[]
        for rid,name,color in ROLES:
            run=s["agent_runs"].get(rid,{})
            config=s["configs"][rid]
            if not config["enabled"] or not {"read_market", "analyze"}.issubset(config["permissions"]):
                status = "disabled"
            elif active and (active["kind"]!="chat" or active["payload"].get("target","all") in ("all",rid)):
                status = "analyzing"
            elif not s["running"]:
                status = "paused"
            elif not worker_ok:
                status = "offline"
            elif pending:
                status = "queued"
            else:
                status = "ready"
            agents.append({"id":rid,"name":name,"color":color,"status":status,
                           "activity_symbol":active["payload"].get("symbol") if status == "analyzing" else None,
                           "last_result_status":run.get("status"),"updated_at":run.get("updated_at"),
                           "summary":run.get("summary"),"avatar":run.get("avatar"),"config":config})
        pf=metrics(s["book"],rt.paper_quotes(s["quotes"]))
        decision=next(reversed(s["decisions"].values()),None)
        return {"version":2,"mode":s["mode"],"running":s["running"],"health":{"db":True,"queue":rt.queue_ok,"worker":worker_ok},
                "work":{"pending":len(pending),"schedule_blocked":rt.schedule_blocked,"last_scheduled_at":s.get("last_auto") or None},
                "data_status":{key:"available" if ok else "unavailable" for key,ok in s["data_ok"].items()},
                "updated_at":s["updated_at"],"agents":agents,"quotes":sorted(s["quotes"].values(),key=lambda q:q.get("as_of",""),reverse=True)[:32],"decision":decision,
                "portfolio":pf,"costs":model_costs(s,claude),
                "supported_symbols":list(market.SYMBOLS),"live_available":False,"market_tick":True,
                                "regional_universe":{"as_of":REGIONAL_CATALOG["as_of"],"source":REGIONAL_CATALOG["source"]},
                "instruments": [{"symbol":i,"asset_class":"crypto","available":True} for i in market.COINS]+[
                    {**row,"asset_class":"stock","available":rt.equity_feed and row["region"]=="usa","display_only":True}
                    for row in REGIONAL_ITEMS]+[
                    {"symbol":i,"asset_class":category,"name":name,"region":"usa" if category=="stock" else None,
                     "available":rt.equity_feed,"display_only":True}
                    for i,(category,name) in INSTRUMENTS.items() if i not in US_WATCH]+[
                    {"symbol":"EUNL:XETR","ticker":"EUNL","name":"iShares Core MSCI World UCITS ETF",
                     "asset_class":"etf","exchange":"Xetra","currency":"EUR","available":False,"display_only":True}],"push":{"enabled":push is not None}}

    display_ticks = {}
    tick_lock = asyncio.Lock()
    tick_uncached = deque()

    @app.get("/v1/desk/tick", dependencies=[Depends(auth)])
    async def tick(symbol: str = Query(min_length=1,max_length=32)):
        if symbol not in market.SYMBOLS:
            if symbol=="EUNL:XETR" or any(row["symbol"]==symbol for row in REGIONAL_ITEMS):
                raise HTTPException(503,"Für diese Börse ist kein Kursfeed verbunden.")
            raise HTTPException(404,"Instrument unbekannt.")
        if symbol not in market.COINS and not rt.equity_feed:
            raise HTTPException(503,"Für diese Börse ist kein Kursfeed verbunden.")
        async with tick_lock:
            now = asyncio.get_running_loop().time()
            entry = display_ticks.get(symbol)
            if entry and now-entry[0] < entry[2]:
                data = entry[1]
            else:
                while tick_uncached and now-tick_uncached[0]>=60:
                    tick_uncached.popleft()
                if len(tick_uncached)>=55:
                    raise HTTPException(429,"Kursabfragelimit erreicht.")
                tick_uncached.append(now)
                try:
                    data = await market.fetch_display_tick(symbol)
                    ttl=30 if data.get("market_open") is False else 4
                except market.DataUnavailable:
                    data=None
                    ttl=12
                if len(display_ticks)>=128 and symbol not in display_ticks:
                    display_ticks.pop(next(iter(display_ticks)))
                display_ticks[symbol]=(now,data,ttl)
        if data is None:
            raise HTTPException(503,"Kein bestätigter neuer Kurs verfügbar.")
        return data

    @app.get("/v1/desk/events", dependencies=[Depends(auth)])
    async def events(after:int=Query(default=0,ge=0)):
        return {"events":store.events(after)}

    @app.websocket("/v1/desk/ws")
    async def ws(socket:WebSocket,after:int=0):
        if after<0 or not compare_digest((socket.headers.get("authorization") or "").encode(),("Bearer "+token).encode()):
            return await socket.close(code=1008)
        await socket.accept()
        try:
            while True:
                batch=store.events(after)
                for event in batch:
                    await socket.send_json(event)
                    after=event["seq"]
                if not batch:
                    try: await asyncio.wait_for(socket.receive_text(),2.0)
                    except asyncio.TimeoutError: pass
        except (WebSocketDisconnect,RuntimeError):
            return

    @app.post("/v1/desk/control", dependencies=[Depends(auth)])
    async def control(body:Control):
        with store.transaction() as tx:
            s=ensure(tx)
            old=(s["running"],s["mode"])
            s.update(body.model_dump(exclude_none=True))
            if old!=(s["running"],s["mode"]):
                s["generation"]+=1
                s["updated_at"]=now_iso()
                tx.event("desk.control","user",{"mode":s["mode"],"running":s["running"]})
            return {"mode":s["mode"],"running":s["running"]}

    @app.patch("/v1/desk/agents/{rid}", dependencies=[Depends(auth)])
    async def change_agent(rid:str,body:Agent):
        if rid not in ROLE_IDS: raise HTTPException(404,"Rolle unbekannt.")
        changes=body.model_dump(exclude_none=True)
        if changes.get("model","local-rules") not in {"local-rules",claude.model if claude else "local-rules"}:
            raise HTTPException(409,"Externe Modelle sind für diese Installation nicht freigeschaltet.")
        with store.transaction() as tx:
            s=ensure(tx)
            s["configs"][rid].update(changes)
            tx.event("agent.config","user",{"id":rid,"fields":list(changes)})
            return s["configs"][rid]

    async def submit(body,kind,bgt):
        payload=body.model_dump(exclude={"request_id"})
        result=rt.enqueue(body.request_id,payload,kind)
        if not result["duplicate"]: bgt.add_task(rt.hint,body.request_id)
        return result

    @app.post("/v1/desk/chat", dependencies=[Depends(auth)])
    async def chat(body:Chat,bgt:BackgroundTasks):
        if body.target not in ROLE_IDS|{"all"}: raise HTTPException(422,"Rolle unbekannt.")
        return await submit(body,"chat",bgt)

    @app.post("/v1/desk/analyses", dependencies=[Depends(auth)])
    async def analysis(body:Analysis,bgt:BackgroundTasks):
        if body.symbol not in market.SYMBOLS: raise HTTPException(409,"Keine geprüfte Kursanbindung.")
        if body.symbol in INSTRUMENTS and not rt.equity_feed:
            raise HTTPException(409,"US-Aktien und US-ETFs brauchen einen eingerichteten Alpaca-IEX-Kurszugang.")
        return await submit(body,"analysis",bgt)

    @app.post("/v1/desk/paper/orders", dependencies=[Depends(auth)])
    async def order(body:PaperOrder,bgt:BackgroundTasks):
        if store.snapshot()["mode"]!="paper": raise HTTPException(409,"Paper Trading ist nicht aktiv.")
        if body.symbol not in market.COINS: raise HTTPException(409,"Keine handelbare Paper-Kursanbindung.")
        return await submit(body,"order",bgt)

    def require_push():
        if push is None:
            raise HTTPException(503,"Firebase-Push ist auf diesem Server noch nicht eingerichtet.")
        return push

    @app.post("/v1/desk/push/devices", dependencies=[Depends(auth)])
    async def register_push(body:Device):
        try: return require_push().register(body.token)
        except ValueError as exc: raise HTTPException(409,"Gerätelimit erreicht.") from exc

    @app.delete("/v1/desk/push/devices", dependencies=[Depends(auth)])
    async def remove_push(body:Device):
        return require_push().remove(body.token)

    @app.post("/v1/desk/push/test", dependencies=[Depends(auth)])
    async def test_push(body:Device,bgt:BackgroundTasks):
        active=require_push()
        if not active.status(body.token)["registered"]:
            raise HTTPException(409,"Dieses Gerät ist nicht für Push registriert.")
        with store.transaction() as tx:
            if not active.queue(tx,"test",token=body.token):
                raise HTTPException(429,"Test wurde kürzlich angefordert oder Warteschlange ist voll.")
        bgt.add_task(rt.hint,"push")
        return {"ok":True,"status":"queued"}

    @app.get("/v1/desk/audit", dependencies=[Depends(auth)])
    async def audit():
        return store.verify_journal()
    return app


def secret(name):
    if path := os.environ.get(name + "_FILE"):
        with open(path, encoding="utf-8") as file:
            return file.read(4096).strip()
    return os.environ[name]


def app_from_env():
    from urllib.parse import quote
    if "DATABASE_URL" in os.environ:
        database = os.environ["DATABASE_URL"]
    else:
        database = "postgresql://desk:" + quote(secret("PGPASSWORD"),safe="") + "@db:5432/desk"
    from .claude import from_env
    from .push import from_env as push_from_env
    storage = Store(database,secret("DESK_AUDIT_KEY").encode())
    return create_app(storage,secret("DESK_TOKEN"),redis_url=os.environ.get("REDIS_URL"),
                      claude=from_env(storage,secret),push=push_from_env(storage))
