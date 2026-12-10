import { parseAtx } from './market.js';

const SOURCE = 'https://www.wienerborse.at/aktien-global-market/nvidia-corp-US67066G1040/historische-daten/';
export const STOCK_SOURCE = SOURCE;
const CATALOG = Object.freeze({name: 'NVIDIA', symbol: 'NVDA'});
const QUESTION = 'Welche Aktie meinst du? Zum Beispiel „NVIDIA“ oder „NVDA“.';
const UNAVAILABLE = 'Für diese Aktie habe ich noch keine geprüfte Kursquelle. In dieser Version kann ich NVIDIA (NVDA) an der Wiener Börse abrufen.';

export function stockQuoteIntent(message, chat = []) {
  const clean = message.toLowerCase().replace(/\s+/gu, ' ').replace(/[?!. ]+$/u, '');
  const alias = /\b(?:nvidia|nividia|nvda|us67066g1040)\b/u;
  const quote = /\b(?:aktien[ -]?kurse?|kurs|schlusspreis|sch(?:lu|lo)sskurs|stock price)\b/u;
  const standalone = /^(?:nvidia|nividia|nvda|us67066g1040)(?: aktie)?$/u;
  const unsafe = /\b(?:kaufen|verkaufen|order|buy|sell|investieren|empfehlung|prognose|bewerten|erklären)\b/u;
  if (unsafe.test(clean) || clean.length > 150) return null;
  if (standalone.test(clean) || alias.test(clean) && quote.test(clean)) {
    return {action:'stock-quote',message,...CATALOG};
  }
  if (/^(?:(?:sag|zeig|nenne|gib)(?:e)? mir |wie ist (?:der )?|was ist (?:der )?)?(?:(?:den|einen|aktuellen|aktuelle) )*(?:aktien[ -]?kurse?|aktienkurs abfragen)$/u.test(clean)) {
    return {action:'stock-guide', message, status:'Aktie gesucht', answer:QUESTION};
  }
  const last = chat.at(-1);
  const recent = Date.now() - Date.parse(last?.at || '');
  if (last?.role === 'assistant' && last.agent === 'Markt-Agent'
    && last.status === 'Aktie gesucht' && recent >= 0 && recent <= 600_000
    && /^(?:[\p{L}\d.&-]+\s*){1,4}$/u.test(clean)) {
    return {action:'stock-guide', message, status:'Quelle nicht verfügbar', answer:UNAVAILABLE};
  }
  return null;
}

function localDay(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone:'Europe/Vienna',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  }).formatToParts(now).map(x=>[x.type,x.value]));
  return {day:p.year+'-'+p.month+'-'+p.day,minute:Number(p.hour)*60+Number(p.minute)};
}
const formatDay = day => day.slice(8,10)+'.'+day.slice(5,7)+'.'+day.slice(0,4);
const shift = (day,d) => new Date(Date.parse(day)+d*86_400_000).toISOString().slice(0,10);

export function readViennaStockClose(csv, now=new Date()) {
  const {day,minute}=localDay(now), max=minute<18*60+5?shift(day,-1):day;
  const rows = [...new Map(parseAtx(csv).filter(([date,price])=>date<=max && price>0)).entries()]
    .sort(([a],[b])=>a.localeCompare(b));
  const row = rows.at(-1), previous = rows.at(-2);
  if (!row || row[0]<shift(day,-7))throw Error('Keine hinreichend aktuellen Schlusskurse');
  return {date:row[0], price:row[1], change:previous ? (row[1]/previous[1]-1)*100:null, source:SOURCE};
}

export async function fetchStockClose({fetcher=globalThis.fetch,now=new Date()}={}) {
  const {day}=localDay(now), start=shift(day,-35);
  const params='?c48840%5BDOWNLOAD%5D=csv&c48840%5BDATETIME_TZ_START_RANGE%5D='+
    formatDay(start)+'&c48840%5BDATETIME_TZ_END_RANGE%5D='+formatDay(day);
  const controller = new AbortController(), timer=setTimeout(()=>controller.abort(),9000);
  try {
    const response=await fetcher(SOURCE+params,{method:'GET',credentials:'omit',
      headers:{Accept:'text/csv, text/plain'},signal:controller.signal});
    if(!response.ok||Number(response.headers?.get?.('content-length'))>100_000)throw Error('Kursquelle');
    const text=await response.text();
    if(text.length>100_000)throw Error('Kursformat');
    return readViennaStockClose(text, now);
  } finally {clearTimeout(timer);}
}

export function formatStockClose(value) {
  const money = new Intl.NumberFormat('de-AT',{style:'currency',currency:'EUR'}).format(value.price);
  const change = value.change===null?'': ' · '+new Intl.NumberFormat('de-AT',{
    style:'percent',maximumFractionDigits:2,signDisplay:'exceptZero',
  }).format(value.change/100) + ' zum vorigen Schluss';
  return 'NVIDIA (NVDA): '+money+' an der Wiener Börse\nSchlusskurs vom '+
    formatDay(value.date)+change+'. Kein US-Echtzeitkurs.';
}
