const ORIGIN='https://www.wienerborse.at';
const PATH='/marktdaten/statistiken/tagesstatistiken/tagesstatistik-download/';
export const STOCK_SOURCE=ORIGIN+PATH;
export const ETF_SOURCE=ORIGIN+'/exchange-traded-funds/';
const ETF_PAGES=[1,2,3,4];
const PINNED=new Set(['US67066G1040','US0378331005','US5949181045','US0231351067',
  'US02079K1079','US30303M1027','US88160R1014','US11135F1012','US0079031078',
  'US46625H1005','US92826C8394','US4781601046','US1912161007','US30231G1022',
  'NL0010273215','DE0007164600','DE0007236101','FR0000121014','CH0038863350',
  'AT0000652011','AT0000937503','AT0000743059','AT0000831706','AT0000746409']);
const DAY=86_400_000;
const dec=value=>{
  const n=String(value??'').trim().replace(/\s/g,'').replace(/\./g,'').replace(',','.');
  return /^[+\-]?\d+(?:\.\d+)?$/.test(n)&&Number.isFinite(+n)?+n:null;
};
const iso=s=>/^\d{8}$/.test(s)?s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6):null;
const valid=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const plain=str=>String(str??'').replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|#160);/gi,' ')
  .replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#0?39;/gi,"'")
  .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
const viennaDay=now=>new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Vienna',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
function dateText(s){
  const d=/^(\d\d)\.(\d\d)\.(\d{4})(?:\s|$)/.exec(s);
  const x=d&&d[3]+'-'+d[2]+'-'+d[1];
  return valid(x)?x:null;
}
export function csvLinks(html,today){
  const rows=[];
  for(const [,r] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
    const cs=[...r.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
    if(cs.length!==4||plain(cs[3][1])!=='CSV')continue;
    const day=dateText(plain(cs[0][1])), href=cs[1][1].match(/\bhref="([^"]+)"/i)?.[1];
    if(!day||day>today||+new Date(today)-+new Date(day)>8*DAY||!href)continue;
    try{
      const url=new URL(href.replaceAll('&amp;','&'),ORIGIN);
      if(url.origin===ORIGIN&&url.pathname===PATH&&!url.username&&!url.password&&
        /^[\w-]{10,40}$/.test(url.searchParams.get('c17795[file]')||''))rows.push({day,url:url.href});
    }catch{}
  }
  return rows.sort((a,b)=>b.day.localeCompare(a.day));
}
export function parseViennaStocks(tsv,day){
  const [hd,...lines]=tsv.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  const fields=hd?.split('\t');
  const required=['Datum','Titel','ISIN','Marktsegment','Preis zuletzt','Datum von Preis zuletzt','Änderung zu Vortag','Geldumsatz'];
  const idx=required.map(k=>fields.indexOf(k));if(idx.some(x=>x<0))throw Error('Vienna equity file structure');
  const seen=new Map();
  for(const line of lines){
    const row=line.split('\t');
    const [report,name,isin,segment,lastText,date,change,turnover]=idx.map(j=>row[j]);
    const asOf=iso(date??''),last=dec(lastText),value=dec(turnover)||0;
    if(iso(report??'')!==day||asOf!==day||!last||last<0||!/^\w{12}$/.test(isin??'')||
      !/^(?:Global Market|Prime Market|Standard Market)/.test(segment??''))continue;
    if(!seen.has(isin)||seen.get(isin).value<value)seen.set(isin,{isin,name:plain(name).slice(0,75),last,
      asOf,change:dec(change),value,kind:'stock',source:STOCK_SOURCE});
  }
  return [...seen.values()].sort((a,b)=>(Number(PINNED.has(b.isin))-Number(PINNED.has(a.isin)))||b.value-a.value)
    .slice(0,100);
}
export function parseViennaEtfs(html,today){
  const table=html.match(/<table\b[^>]*\bclass="[^"]*\boverview-table\b[^"]*"[^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if(!table||!table.includes('data-sort="price"')||!table.includes('data-sort="datetime"')||
    !table.includes('data-sort="isin"'))throw Error('Vienna ETF overview structure');
  const seen=new Set(),out=[];
  for(const [,r] of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
    const cells=[...r.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(x=>x[1]);
    if(cells.length<8)continue;
    const isin=plain(cells[4]), name=plain(cells[0]), last=dec(plain(cells[1]));
    const dt=plain(cells[3]),asOf=dateText(dt),time=dt.match(/\b([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\b/)?.[0]||null;
    const change=dec(plain(cells[2]).split('%')[0]), value=dec(plain(cells[7]))||0;
    const src=cells[0].match(/data-isin="([A-Z0-9]{12})"/)?.[1];
    if(src!==isin||seen.has(isin)||!name||!last||last<0||!asOf||!time||asOf>today||
       +new Date(today)-+new Date(asOf)>5*DAY||!name.toUpperCase().includes('ETF'))continue;
    seen.add(isin);out.push({isin,name:name.slice(0,75),last,asOf,time,change,value,kind:'etf',source:ETF_SOURCE});
  }
  return out;
}
async function request(fetcher,url,max,encoding='utf-8'){
  const r=await fetcher(url,{method:'GET',redirect:'error',credentials:'omit',
    signal:AbortSignal.timeout(9000),headers:{Accept:'text/html,text/csv,text/plain,*/*;q=0.1'}});
  if(!r.ok||Number(r.headers?.get?.('content-length'))>max)throw Error('Vienna source unavailable');
  const buf=await r.arrayBuffer();
  if(buf.byteLength>max)throw Error('Vienna source too large');
  return new TextDecoder(encoding).decode(buf);
}
export function createViennaWatchlist({fetcher=globalThis.fetch,now=()=>new Date()}={}){
  let stocks=[],etfs=[],checkedStock=null,pending;
  async function check(){
    if(pending)return pending;
    pending=(async()=>{
      const when=now(),today=viennaDay(when);
      async function loadStock(){
        const links=csvLinks(await request(fetcher,STOCK_SOURCE,400_000),today);
        if(!links.length)throw Error('No current equity file');
        if(checkedStock===links[0].day&&stocks.length)return;
        const rows=parseViennaStocks(await request(fetcher,links[0].url,600_000,'windows-1252'),links[0].day);
        if(rows.length<20)throw Error('Too few equity rows');
        stocks=rows;checkedStock=links[0].day;
      }
      async function loadEtfs(){
        const result=await Promise.allSettled(ETF_PAGES.map(page=>request(fetcher,ETF_SOURCE+
          '?c8001-page='+page+'&c8001-sort=-totalValue&per-page=50',450_000).then(h=>parseViennaEtfs(h,today))));
        const fresh=new Map();
        for(const x of result)if(x.status==='fulfilled')for(const e of x.value)fresh.set(e.isin,e);
        if(fresh.size<20)throw Error('Too few ETF quotes');
        const partial=result.some(x=>x.status==='rejected');
        etfs=partial?[...new Map([...etfs.map(x=>[x.isin,{...x,cached:true}]),...fresh]).values()]:[...fresh.values()];
        return partial;
      }
      const rs=await Promise.allSettled([loadStock(),loadEtfs()]);
      const down=rs.flatMap((x,i)=>x.status==='rejected'||x.value===true?[i===0?'stock':'etf']:[]);
      const rows=[...stocks,...etfs].map(row=>({...row,stale:down.includes(row.kind)||!!row.cached||
        +new Date(today)-+new Date(row.asOf)>4*DAY}));
      return {checkedAt:when.toISOString(),rows,down};
    })().finally(()=>{pending=null;});
    return pending;
  }
  return {check};
}
