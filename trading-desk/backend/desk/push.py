"""Private FCM HTTP v1 notifications and bounded persistent delivery queue."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import time
from uuid import uuid4

from cryptography.fernet import Fernet
import httpx

CHANNEL="desk-trading-v2"
TOKEN_PATTERN=r"^[A-Za-z0-9_:\-]{32,1024}$"
NOTICE={
    "test": ("Trading-Desk · Test", "Diese Push-Nachricht wurde vom Server gesendet."),
    "paper": ("Trading-Desk", "Eine neue Paper-Transaktion ist in der App verfügbar."),
    "data": ("Trading-Desk · Kursdaten", "Ein Kursanbieter ist vorübergehend nicht verlässlich."),
    "signal": ("Trading-Desk · Neue Analyse", "Eine geprüfte Marktanalyse ist jetzt verfügbar."),
}
CAP=8
EXPIRES=6*3600

class Gone(Exception):
    pass

class Retry(Exception):
    pass

class Reject(Exception):
    pass

class Google:
    def __init__(self,path,project):
        from google.oauth2 import service_account
        if not re.fullmatch(r"[a-z][a-z0-9-]{4,29}",project):
            raise ValueError("Invalid FCM project")
        with open(path,encoding="utf-8") as f:
            config=json.load(f)
        if config.get("project_id")!=project or config.get("token_uri")!="https://oauth2.googleapis.com/token":
            raise ValueError("FCM credential does not match configured project or approved Google host")
        self.credentials=service_account.Credentials.from_service_account_info(config,scopes=["https://www.googleapis.com/auth/firebase.messaging"])
        self.url=f"https://fcm.googleapis.com/v1/projects/{project}/messages:send"

    def send(self,token,kind):
        from google.auth.transport.requests import Request
        title,body=NOTICE[kind]
        headers={}
        request=Request()
        try:
            self.credentials.before_request(lambda *a,**kw:request(*a,**{**kw,"timeout":5}),"POST",self.url,headers)
            r=httpx.post(self.url,headers=headers,timeout=8,follow_redirects=False,json={"message":{
                "token":token,"data":{"desk":"v2"},"notification":{"title":title,"body":body},
                "android":{"priority":"HIGH" if kind=="test" else "NORMAL","ttl":"900s",
                           "notification":{"channel_id":CHANNEL,"tag":"desk-"+kind}}}})
        except (httpx.HTTPError,TimeoutError) as e:
            raise Retry() from e
        if r.status_code==200 and isinstance(r.json().get("name"),str):
            return
        if r.status_code==404:
            try: details=r.json().get("error",{}).get("details",[])
            except ValueError: details=[]
            if any(d.get("errorCode")=="UNREGISTERED" for d in details if isinstance(d,dict)):
                raise Gone()
        if r.status_code==429 or r.status_code>=500:
            raise Retry()
        raise Reject()

class Push:
    def __init__(self,store,sender):
        self.store,self.sender=store,sender
        self.key=hmac.digest(store.key,b"desk/fcm/device/identifier/v1","sha256")
        self.enc=Fernet(base64.urlsafe_b64encode(hmac.digest(store.key,b"desk/fcm/device/encryption/v1","sha256")))

    def device_id(self,token):
        return hmac.digest(self.key,token.encode(),"sha256").hex()

    def register(self,token):
        with self.store.transaction() as tx:
            d=tx.state.setdefault("push_devices",{})
            key=self.device_id(token)
            if key not in d and len(d)>=CAP:
                raise ValueError("Zu viele Push-Geräte.")
            d[key]={**d.get(key,{}),"device":self.enc.encrypt(token.encode()).decode(),"updated":int(time.time())}
        return {"ok":True,"registered":True}

    def status(self,token):
        s=self.store.snapshot()
        return {"enabled":True,"registered":self.device_id(token) in s.get("push_devices",{})}

    def remove(self,token):
        with self.store.transaction() as tx:
            key=self.device_id(token)
            tx.state.setdefault("push_devices",{}).pop(key,None)
            for ident,msg in list(tx.state.setdefault("push_outbox",{}).items()):
                if msg["device_id"]==key: del tx.state["push_outbox"][ident]
        return {"ok":True,"registered":False}

    def queue(self,tx,kind,token=None,dedupe=None):
        now=int(time.time())
        devices=tx.state.setdefault("push_devices",{})
        outgoing=tx.state.setdefault("push_outbox",{})
        history=tx.state.setdefault("push_notices",{})
        for ident,row in list(outgoing.items()):
            if now-row["at"]>=EXPIRES or row["device_id"] not in devices:
                del outgoing[ident]
        for ident,at in list(history.items()):
            if now-at>=EXPIRES:del history[ident]
        ids=[self.device_id(token)] if token else list(devices)
        count=0
        for key in ids:
            if key not in devices or len(outgoing)>=64:
                continue
            trace=dedupe or kind
            idx=hashlib.sha256((key+trace).encode()).hexdigest()
            cooldown=45 if kind=="test" else 3600 if kind=="data" else 900
            if now-history.get(idx,0)<cooldown:continue
            if len(history)>=256:continue
            history[idx]=now
            req=uuid4().hex
            outgoing[req]=dict(device_id=key,kind=kind,at=now,next=now,attempts=0)
            count+=1
        return count

    async def once(self):
        now=int(time.time())
        with self.store.transaction() as tx:
            out=tx.state.get("push_outbox",{})
            ds=tx.state.get("push_devices",{})
            item=next(((key,v) for key,v in out.items() if v["next"]<=now),None)
            if not item:return
            key,job=item
            rid=job["device_id"]
            dev=ds.get(rid)
            if not dev or now-job["at"]>=EXPIRES or job["attempts"]>=3:
                del out[key]
                return
            ciphertext=dev["device"]
            stamp=uuid4().hex
            job.update(next=now+120,attempts=job["attempts"]+1,lease=stamp)
            kind=job["kind"]
        state="accepted_by_fcm"
        try:
            token=self.enc.decrypt(ciphertext.encode()).decode()
            await asyncio.wait_for(asyncio.to_thread(self.sender.send,token,kind),timeout=20)
        except Gone:
            state="unregistered"
        except Reject:
            state="provider_rejected"
        except Exception:
            state="delivery_unconfirmed"
        with self.store.transaction() as tx:
            out=tx.state.get("push_outbox",{})
            job=out.get(key)
            if not job or job.get("lease")!=stamp:return
            if state=="delivery_unconfirmed" and job["attempts"]<3:
                job["next"]=int(time.time())+60*job["attempts"]
            else:
                del out[key]
                if state=="unregistered":
                    tx.state.get("push_devices",{}).pop(rid,None)
            tx.event("push."+state,"system",{"kind":kind},"done" if state=="accepted_by_fcm" else "blocked")

def from_env(store):
    path=os.getenv("DESK_FCM_ACCOUNT_FILE")
    project=os.getenv("DESK_FCM_PROJECT")
    if not path and not project:return None
    if not path or not project:raise ValueError("FCM requires both project and service account file")
    return Push(store,Google(path,project))
