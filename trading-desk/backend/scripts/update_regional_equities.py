"""Generate regional equity watchlists from dated iShares ACWI holdings."""
import csv
import hashlib
import io
import json
import re
from collections import defaultdict
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.request import urlopen

SOURCE='https://www.ishares.com/us/products/239600/'
COUNTRIES={'usa':'United States','europe':'Austria|Belgium|Czech Republic|Czechia|Denmark|Finland|France|Germany|Greece|Hungary|Ireland|Italy|Netherlands|Norway|Poland|Portugal|Spain|Sweden|Switzerland|United Kingdom','asia':'China|Hong Kong|India|Indonesia|Japan|Korea (South)|Malaysia|Philippines|Singapore|Taiwan|Thailand'}

def generate(content):
    if len(content)>2_000_000: raise ValueError('holdings too large')
    rows=list(csv.reader(io.StringIO(content.decode('utf-8-sig'))))
    if rows[0]!=['iShares MSCI ACWI ETF'] or rows[1][0]!='Fund Holdings as of':
        raise ValueError('unexpected holdings file')
    as_of=datetime.strptime(rows[1][1],'%b %d, %Y').date().isoformat()
    fields={'Ticker','Name','Asset Class','Market Value','Location','Exchange','Market Currency'}
    start=next(i for i,row in enumerate(rows) if fields.issubset(row))
    regions={c:r for r,cs in COUNTRIES.items() for c in cs.split('|')}
    ranked=defaultdict(dict)
    for values in rows[start+1:]:
        r=dict(zip(rows[start],values)); country=r.get('Location'); region=regions.get(country)
        if not region or r.get('Asset Class')!='Equity': continue
        ticker,name,exchange,currency=(r.get(k,'').strip() for k in ('Ticker','Name','Exchange','Market Currency'))
        if not re.fullmatch(r'[A-Z0-9][A-Z0-9 ./-]{0,20}',ticker) or not re.fullmatch(r'[A-Z]{3}',currency) or not name or not exchange or 'UNLISTED' in exchange.upper() or exchange=='-': continue
        try: value=Decimal(r.get('Market Value','').replace(',',''))
        except InvalidOperation: continue
        if not value.is_finite() or value<=0: continue
        key=(exchange,ticker,currency); item=dict(ticker=ticker,name=name,exchange=exchange,currency=currency,country=country,region=region)
        if key not in ranked[region] or value>ranked[region][key][0]: ranked[region][key]=(value,item)
    items=[]
    for region in COUNTRIES:
        shortlist=sorted(ranked[region].items(),key=lambda row:(-row[1][0],row[0]))[:100]
        if len(shortlist)!=100: raise ValueError('cannot form regional top 100')
        for i,(key,(_,item)) in enumerate(shortlist,1):
            t=item['ticker']
            item['symbol']=({'BRKB':'BRK.B','BRK B':'BRK.B','BRK/B':'BRK.B'}.get(t,t) if region=='usa'
                            else region.upper()+':'+hashlib.sha256('|'.join(key).encode()).hexdigest()[:12])
            item['rank']=i; items.append(item)
    if len({r['symbol'] for r in items})!=300: raise ValueError('duplicate symbols')
    return dict(as_of=as_of,source=SOURCE,method='Regional top 100 listed equity positions by iShares ACWI holding value (not absolute market cap)',items=items)

if __name__=='__main__':
    with urlopen(SOURCE+'fund/latest-holdings.csv',timeout=30) as f: content=f.read(2_000_001)
    data=generate(content)
    path=Path(__file__).resolve().parents[1]/'desk'/'regional_equities.json'
    pending=path.with_suffix('.tmp')
    pending.write_text(json.dumps(data,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf-8')
    pending.replace(path)
    print(data['as_of'],len(data['items']))
