import { MARKET_FEEDS, NEWS_FEEDS, newsLink } from './market.js';

const DAY=86400000;
const IDX=['SP500','NASDAQCOM','NIKKEI225','ATX'];
const finite=Number.isFinite;
const percent=n=>finite(n)?(n>0?'+':'')+n.toFixed(2).replace('.',',')+' %':'—';
const localTime=(now,zone)=>Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
  timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
}).formatToParts(now).map(x=>[x.type,x.value]));
export const DESK_MARKETS=Object.freeze(MARKET_FEEDS.filter(f=>IDX.includes(f.id)));
const sample={
  rows:[{id:'NASDAQCOM',asOf:'2026-01-02',last:105,day1:1.2,day5:3.2,day20:5,sma:101,
    points:[99,100,98,102,101,103,104,105],volume:2800000,volumeBaseline:1000000},
  {id:'VIXCLS',asOf:'2026-01-02',last:16,day1:-1}],
  news:[],unavailable:[],
};
const sourceFor=id=>MARKET_FEEDS.find(f=>f.id===id)?.source;
export function tradingDesk(report,id='NASDAQCOM',{now=new Date(),demo=false}={}){
  const feed=DESK_MARKETS.find(f=>f.id===id)||DESK_MARKETS[1];
  const clock=demo?new Date('2026-01-02T22:00:00Z'):now;
  const data=demo?sample:(report||{});
  const off=new Set(data.unavailable??[]);
  const picked=demo?DESK_MARKETS[1]:feed;
  const rows=Array.isArray(data.rows)?data.rows:[];
  const row=rows.find(r=>r.id===picked.id);
  const local=localTime(clock,picked.zone), localDay=local.year+'-'+local.month+'-'+local.day;
  const age=row?Math.round((Date.parse(localDay)-Date.parse(row.asOf))/DAY):NaN;
  const stale=!row||!finite(age)||age<0||age>4||off.has(picked.id);
  const points=(row?.points??[]).filter(n=>finite(n)&&n>0).slice(-21);
  const change=finite(row?.day5)&&finite(row?.day20)&&row?.last>0&&row?.sma>0;
  const above=change?(row.last/row.sma-1)*100:null;
  const up=change&&row.day5>0.5&&row.day20>1&&above>0.5;
  const down=change&&row.day5<-.5&&row.day20<-1&&above<-.5;
  const vol=row?.volume>0&&row?.volumeBaseline>0?row.volume/row.volumeBaseline:null;
  const vix=rows.find(r=>r.id==='VIXCLS');
  const vixAge=vix?(+clock-Date.parse(vix.asOf))/DAY:NaN;
  const volatility=finite(vix?.last)&&finite(vixAge)&&vixAge>=0&&vixAge<=5&&!off.has('VIXCLS')?vix.last:null;
  const candidates=(data.news??[]).filter(a=>{
    const f=NEWS_FEEDS.find(x=>x.id===a.feed);
    const h=(+clock-Date.parse(a.date))/3600000;
    return f&&f.kind!=='Welt'&&h>=0&&h<=48&&!off.has(f.id)&&newsLink(a.link,f);
  }).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,3).map(a=>{
    const f=NEWS_FEEDS.find(x=>x.id===a.feed);
    return {title:a.title,source:f.name,url:newsLink(a.link,f),date:a.date};
  });
  const held=stale||!change||(!demo&&vol===null)||volatility===null;
  const highRisk=volatility!==null&&volatility>=30;
  // Never output a buy from sources that supply only daily closes without volume.
  const verdict=stale?'WARTEN':highRisk||down?'LASSEN':held||!up||vol<1.5?'WARTEN':'KAUFEN';
  const reason=stale?'Kurs fehlt, ist veraltet oder wurde nur aus dem Cache geladen.':
    highRisk?'Der allgemeine US-Risikomesser VIX ist erhöht.':
    down?'Kurs unter dem 20-Tage-Mittel; Kurz- und Mittelfristtrend fallen.':
    held?'Ohne bestätigtes Volumen und aktuelle Risikodaten kein Kaufsignal.':
    verdict==='KAUFEN'?'Im Szenario bestätigen Trend, Volumen und Risikofilter einander.':
    'Die Filter bestätigen kein gemeinsames Signal.';
  return {id:picked.id,name:picked.name,asOf:row?.asOf??null,last:finite(row?.last)?row.last:null,
    checkedAt:!demo?data.checkedAt??null:null,points,verdict,reason,demo,candidates,
    roles:[
      {label:'Scanner',state:stale?'Datenlücke':vol>=1.5?'Auffällig':'Beobachtet',detail:(finite(row?.day1)?'Letzter Handelstag '+percent(row.day1)+'. ':'')+
        (vol!==null?'Volumen '+vol.toFixed(1).replace('.',',')+'× Basis.':'Kein vergleichbares Volumen in dieser Quelle.'),url:demo?null:sourceFor(picked.id)},
      {label:'News',state:candidates.length?'Meldungen da':demo?'Beispiel':'Keine geprüft',detail:demo?'Fiktives Szenario; keine aktuelle Nachricht.':candidates.length?'Aktuelle Wirtschaftsquellen. Zeitliche Nähe ist kein Nachweis für eine Kursursache.':'Keine aktuellen, erreichbaren Wirtschaftsquellen im Bericht.'},
      {label:'Trader',state:stale||!change?'Offen':up?'Aufwärts':down?'Abwärts':'Gemischt',detail:'5 Tage '+percent(row?.day5)+' · 20 Tage '+percent(row?.day20)+' · zum Mittel '+percent(above)+'. Keine Order.'},
      {label:'Risiko',state:volatility===null?'Datenlücke':highRisk?'Erhöht':'Geprüft',detail:volatility===null?'Kein hinreichend aktueller VIX.':'VIX '+volatility.toFixed(2).replace('.',',')+' (US-Markt, kein Maß für Einzelpositionen).',url:demo?null:sourceFor('VIXCLS')},
      {label:'Kontrolle',state:stale?'Blockiert':'Datierung OK',detail:row?.asOf?'Stand '+row.asOf+' · '+(demo?'fiktiv':stale?'nicht als frisch bestätigt':'Schlusswert, nicht live')+'.':'Kein verwertbarer Schlusswert.'},
      {label:'Skeptiker',state:verdict,detail:reason},
    ]};
}
