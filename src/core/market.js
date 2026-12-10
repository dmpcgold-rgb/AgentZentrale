/* Read-only: only fixed public feeds, no account, wallet, model, or position data. */
const fred = 'https://fred.stlouisfed.org';
const vienna = 'https://www.wienerborse.at/index/atx-AT0000999982/historische-daten/';
const fxUrl = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';
const ecbFx = 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html';
const market = [
  ['SP500','S&P 500','USA','index','America/New_York',16*60+20],
  ['NASDAQCOM','Nasdaq Composite','USA','index','America/New_York',16*60+20],
  ['NIKKEI225','Nikkei 225','Japan','index','Asia/Tokyo',15*60+45],
  ['ATX','ATX','Österreich','index','Europe/Vienna',18*60+5],
  ['VIXCLS','VIX','USA','points','America/New_York',16*60+30],
  ['DCOILBRENTEU','Brent-Spot','Energie','usd','UTC',0],
  ['DGS10','US-Rendite · 10 Jahre','USA','bps','America/New_York',16*60+30],
  ['EURUSD','EUR/USD','Devisen','fx','Europe/Vienna',16*60+10],
];
export const MARKET_FEEDS = Object.freeze(market.map(([id,name,region,unit,zone,minute]) => Object.freeze({
  id,name,region,unit,zone,minute,source:id==='ATX'?vienna:id==='EURUSD'?ecbFx:fred+'/series/'+id,
})));
export const NEWS_FEEDS = Object.freeze([
  ['ard-world','tagesschau · Ausland','Welt','https://www.tagesschau.de/ausland/index~rss2.xml',['www.tagesschau.de','tagesschau.de']],
  ['ard-business','tagesschau · Wirtschaft','Wirtschaft','https://www.tagesschau.de/wirtschaft/index~rss2.xml',['www.tagesschau.de','tagesschau.de']],
  ['dw','Deutsche Welle','Welt','https://rss.dw.com/rdf/rss-de-all',['dw.com','www.dw.com']],
  ['bbc-world','BBC News · Welt','Welt','https://feeds.bbci.co.uk/news/world/rss.xml',['bbc.com','www.bbc.com','bbc.co.uk','www.bbc.co.uk']],
  ['bbc-business','BBC News · Wirtschaft','Wirtschaft','https://feeds.bbci.co.uk/news/business/rss.xml',['bbc.com','www.bbc.com','bbc.co.uk','www.bbc.co.uk']],
  ['un','UN News','Welt','https://news.un.org/feed/subscribe/en/news/all/rss.xml',['news.un.org']],
  ['fed','Federal Reserve','Zentralbanken','https://www.federalreserve.gov/feeds/press_all.xml',['federalreserve.gov','www.federalreserve.gov']],
  ['ecb','Europäische Zentralbank','Zentralbanken','https://www.ecb.europa.eu/rss/press.html',['www.ecb.europa.eu','ecb.europa.eu']],
].map(([id,name,kind,url,hosts])=>Object.freeze({id,name,kind,url,hosts:Object.freeze(hosts)})));
const dayMs=86_400_000;
const dataDate=/^\d{4}-\d{2}-\d{2}$/;
const acceptedDate = value => typeof value==='string' && dataDate.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
const shift=(day,number)=>new Date(Date.parse(day)+number*dayMs).toISOString().slice(0,10);
const zoneParts=(now,zone)=>Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
  timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
}).formatToParts(now).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
const zoneDate=(now,zone)=>{const a=zoneParts(now,zone);return a.year+'-'+a.month+'-'+a.day;};
const deutsche = day => day.slice(8,10)+'.'+day.slice(5,7)+'.'+day.slice(0,4);
const number = value => typeof value==='string' && /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim()) && Number.isFinite(Number(value)) ? Number(value) : null;

export function parseSeries(text,id,from="") {
  const lines=String(text).replace(/^\uFEFF/,'').trim().split(/\r?\n/), header=lines.shift()?.split(',');
  const index=header?.indexOf(id);
  if (!(index>0)||!['observation_date','DATE'].includes(header?.[0])) throw Error('Kursformat');
  return lines.flatMap(line=>{
    const f=line.split(','), v=number(f[index]);
    return f[0]>=from&&acceptedDate(f[0])&&v!==null?[[f[0],v]]:[];
  });
}
export function parseAtx(text) {
  const lines=String(text).replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  const fields=lines.shift()?.split(';').map(s=>s.replace(/^"|"$/g,''));
  const close=fields?.indexOf('Schlusspreis');
  if (!(close>0)||fields[0]!=='Datum') throw Error('ATX-Format');
  return lines.flatMap(line=>{
    const parts=line.split(';').map(s=>s.trim().replace(/^"|"$/g,''));
    const match=/^(\d\d)\.(\d\d)\.(\d{4})$/.exec(parts[0]), v=number(parts[close]?.replaceAll('.','').replace(',','.'));
    const date=match&&match[3]+'-'+match[2]+'-'+match[1];
    return acceptedDate(date)&&v!==null?[[date,v]]:[];
  });
}
export function parseFx(text) {
  if(!/<gesmes:Envelope\b/.test(text))throw Error('EZB-Format');
  return Array.from(text.matchAll(/<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]\s*>([\s\S]*?)<\/Cube>/g))
    .flatMap(([,date,rows])=>{
      const v=number(/<Cube\s+currency=['"]USD['"]\s+rate=['"]([^'"]+)['"]\s*\/>/.exec(rows)?.[1]);
      return acceptedDate(date)&&v!==null?[[date,v]]:[];
    });
}
export function computeMarket(feed, rows, now=new Date()) {
  const p=zoneParts(now,feed.zone), local=p.year+'-'+p.month+'-'+p.day;
  const max=Number(p.hour)*60+Number(p.minute)<feed.minute?shift(local,-1):local;
  const seen=new Map();
  for(const [d,v] of rows) if(acceptedDate(d)&&d<=max&&Number.isFinite(v)&&(v>0||feed.unit==='bps')) seen.set(d,v);
  const seq=[...seen].sort(([a],[b])=>a.localeCompare(b));
  if(!seq.length)return null;
  const [asOf,last]=seq.at(-1), previous=seq.at(-2)?.[1];
  const change=n=>seq.length>n?feed.unit==='bps'?(last-seq.at(-n-1)[1])*100:(last/seq.at(-n-1)[1]-1)*100:null;
  const day1=change(1), day5=change(5), day20=change(20);
  const sma=seq.length>=20?seq.slice(-20).reduce((sum,[,n])=>sum+n,0)/20:null;
  const above=sma>0?(last/sma-1)*100:null;
  const trend=feed.unit==='index'&&day20!==null&&above!==null?
    day20>.5&&above>.5?'Aufwärts':day20<-.5&&above<-.5?'Abwärts':'Gemischt':null;
  return {id:feed.id,asOf,last,previous:previous??null,day1,day5,day20,sma,trend,
    points:seq.slice(-21).map(([,value])=>value)};
}
const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
const decode = value => value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(full,key)=>{
  if(key[0]!=='#')return entities[key.toLowerCase()]??full;
  const hex=key[1].toLowerCase()==='x', n=parseInt(key.slice(hex?2:1),hex?16:10);
  return n>=32&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):' ';
});
const clean = value => decode(value.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/,'$1').replace(/<[^>]*>/g,' '))
  .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
const field = (item,name) => new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+name+'>','i').exec(item)?.[1]??'';
export function newsLink(input,feed) {
  try {
    const url=new URL(input);
    if(url.protocol!=='https:'||url.port||url.username||url.password||!feed.hosts.includes(url.hostname)||url.pathname==='/')return null;
    url.search='';url.hash='';
    return url.href;
  }catch{return null;}
}
export function parseNews(text,feed,now=new Date()) {
  if(!/<(?:rss|rdf:RDF)[\s>]/i.test(text))throw Error('Nachrichtenformat');
  return Array.from(text.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)).slice(0,32).flatMap(([,item])=>{
    const title=clean(field(item,'title')).slice(0,210), link=newsLink(clean(field(item,'link')),feed);
    const date=Date.parse(clean(field(item,'pubDate')||field(item,'dc:date')));
    if(!title||!link||!Number.isFinite(date)||date>+now+60*60*1000||+now-date>7*dayMs)return [];
    return [{title,link,date:new Date(date).toISOString(),feed:feed.id}];
  });
}
const keyTitle=s=>s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export function selectNews(rows) {
  const links=new Set(),titles=new Set(),counts=new Map();
  const preferred = new Set(['ard-world','ard-business','dw']);
  const sortByAge=(a,b)=>b.date.localeCompare(a.date);
  const recent=[...rows].sort(sortByAge), buckets={local:[],other:[]};
  // Stories in German get the first slots; authoritative foreign sources still appear.
  for(const item of [...recent.filter(n=>preferred.has(n.feed)),...recent.filter(n=>!preferred.has(n.feed))]){
    const key=keyTitle(item.title), count=counts.get(item.feed)||0;
    if(links.has(item.link)||titles.has(key)||count>=6)continue;
    links.add(item.link);titles.add(key);counts.set(item.feed,count+1);
    buckets[preferred.has(item.feed)?'local':'other'].push(item);
  }
  return [...buckets.local.slice(0,12).sort(sortByAge),...buckets.other.slice(0,10).sort(sortByAge)];
}
function marketURL(feed,now) {
  const day=zoneDate(now,feed.zone),start=shift(day,-79);
  if(feed.id==='ATX')return vienna+'?c7012%5BDOWNLOAD%5D=csv&c7012%5BDATETIME_TZ_START_RANGE%5D='+deutsche(start)+'&c7012%5BDATETIME_TZ_END_RANGE%5D='+deutsche(day);
  if(feed.id==='EURUSD')return fxUrl;
  return fred+'/graph/fredgraph.csv?id='+feed.id;
}
const MAX_BODY=2_000_000;
async function get(url,fetcher){
  const c=new AbortController(), timer=setTimeout(()=>c.abort(),9000);
  try{
    const response=await fetcher(url,{method:'GET',headers:{Accept:'text/csv, text/plain, application/rss+xml, application/xml'},signal:c.signal,credentials:'omit'});
    if(!response.ok||Number(response.headers?.get?.('content-length'))>MAX_BODY)throw Error('Datenquelle');
    const text=await response.text();
    if(text.length>MAX_BODY||/^\s*<!doctype html/i.test(text))throw Error('Datenformat');
    return text;
  }finally{clearTimeout(timer);}
}
export async function collectMarkets({fetcher=globalThis.fetch,now=new Date(),previous}={}) {
  const tasks=[
    ...MARKET_FEEDS.map(feed=>({id:feed.id, async run(){
      const source=marketURL(feed,now), day=zoneDate(now,feed.zone), start=shift(day,-79);
      let text;
      try{text=await get(source,fetcher);}
      catch(error){
        if(!source.startsWith(fred+'/graph/'))throw error;
        text=await get(source+'&cosd='+start+'&coed='+day,fetcher);
      }
      const points=feed.id==='ATX'?parseAtx(text):feed.id==='EURUSD'?parseFx(text):parseSeries(text,feed.id,start);
      const quote=computeMarket(feed,points,now);
      if(!quote)throw Error('Keine Kurse');
      return quote;
    }})),
    ...NEWS_FEEDS.map(feed=>({id:feed.id,news:true, async run(){
      const text=await get(feed.url,fetcher);
      return parseNews(text,feed,now);
    }})),
  ];
  const checkedAt=now.toISOString(),rows=[],news=[],unavailable=[];let next=0;
  await Promise.all(Array.from({length:5},async()=>{
    for(let i=next++;i<tasks.length;i=next++){
      const task=tasks[i];
      try{
        const result=await task.run();
        if(task.news)news.push(...result);
        else rows.push(result);
      }catch{
        unavailable.push(task.id);
        if(task.news)news.push(...(previous?.news??[]).filter(n=>n.feed===task.id&&+now-Date.parse(n.date)<=7*dayMs));
        else {
          const older=previous?.rows?.find(q=>q.id===task.id);
          if(older)rows.push(older);
        }
      }
    }
  }));
  return {checkedAt,rows:rows.sort((a,b)=>MARKET_FEEDS.findIndex(f=>f.id===a.id)-MARKET_FEEDS.findIndex(f=>f.id===b.id)),
    news:selectNews(news), unavailable};
}
export function marketSignals(report,now=new Date()) {
  const out=[];
  for(const q of report?.rows??[]){
    const feed=MARKET_FEEDS.find(f=>f.id===q.id);
    if(!feed||report.unavailable.includes(q.id)||!Number.isFinite(q.day1))continue;
    const day=zoneDate(now,feed.zone);
    if(![day,shift(day,-1)].includes(q.asOf))continue;
    const signal=feed.unit==='index'?Math.abs(q.day1)>=2.5:
      q.id==='VIXCLS'?q.day1>=25&&q.last-q.previous>=5:q.id==='DCOILBRENTEU'&&Math.abs(q.day1)>=5;
    if(signal)out.push({key:q.id+':'+q.asOf,title:feed.name,body:(q.day1>0?'+':'')+q.day1.toFixed(1).replace('.',',')+' % · Stand '+deutsche(q.asOf)});
  }
  for(const article of report?.news??[]){
    const re=article.feed==='fed'?/^Federal Reserve issues FOMC statement\b/i:article.feed==='ecb'?/^(?:Monetary policy decisions|Geldpolitische Beschlüsse)(?:\b|\s|$)/i:null;
    if(re?.test(article.title)&&!report.unavailable.includes(article.feed)&&+now-Date.parse(article.date)<18*60*60*1000)
      out.push({key:article.feed+':'+article.date.slice(0,10),title:article.feed==='fed'?'US-Notenbank':'Europäische Zentralbank',body:'Neuer geldpolitischer Beschluss · Quelle im Markt-Agenten.'});
  }
  return out;
}
