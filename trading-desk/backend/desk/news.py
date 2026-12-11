"""Public primary-source context, never a causal market explanation."""
import asyncio
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import time
from urllib.parse import urlsplit
from xml.etree import ElementTree
import httpx

FED="https://www.federalreserve.gov/feeds/press_monetary.xml"

def parse(body, now):
    if len(body)>300_000 or b"<!DOCTYPE" in body.upper() or b"<!ENTITY" in body.upper():
        return []
    out=[]
    try: root=ElementTree.fromstring(body)
    except ElementTree.ParseError: return []
    for item in root.findall("./channel/item")[:40]:
        try:
            link=item.findtext("link","").strip()
            u=urlsplit(link)
            if u.scheme!="https" or u.netloc!="www.federalreserve.gov" or not u.path.startswith("/newsevents/pressreleases/"):
                continue
            t=parsedate_to_datetime(item.findtext("pubDate",""))
            if t.tzinfo is None or not now-timedelta(days=7)<=t<=now+timedelta(seconds=30):
                continue
            title=" ".join(item.findtext("title","").split())[:240]
            if title:
                out.append(dict(title=title,url=link,published_at=t.isoformat(),source="Federal Reserve",verified=True))
        except (ValueError,TypeError,OverflowError):
            continue
    return out[:8]

class News:
    def __init__(self):
        self.feed=[]
        self.until=0
        self.lock=asyncio.Lock()

    async def get(self):
        async with self.lock:
            if time.monotonic()<self.until:return self.feed
            try:
                raw=bytearray()
                async with httpx.AsyncClient(timeout=5,follow_redirects=False) as c:
                    async with c.stream("GET",FED) as r:
                        r.raise_for_status()
                        async for chunk in r.aiter_bytes(chunk_size=16384):
                            raw.extend(chunk)
                            if len(raw)>300_000:break
                self.feed=parse(bytes(raw),datetime.now(timezone.utc))
                self.until=time.monotonic()+900
            except httpx.HTTPError:
                self.feed=[]
                self.until=time.monotonic()+120
            return self.feed
