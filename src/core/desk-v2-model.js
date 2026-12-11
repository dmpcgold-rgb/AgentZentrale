export const PAGES=Object.freeze({
  desk:'Trading-Desk',dashboard:'Dashboard',agents:'Agenten',chat:'Gruppenchat',portfolio:'Portfolio',history:'Historie',settings:'Einstellungen',
});
export const AGENT_STYLE=Object.freeze({
  scanner:{name:'Scanner',color:'#3467C0'},news:{name:'News Analyst',color:'#9A6D04'},trader:{name:'Trader',color:'#087C68'},
  skeptic:{name:'Skeptiker',color:'#7044B7'},risk:{name:'Risikomanager',color:'#536175'},exit:{name:'Exit Manager',color:'#A74348'},
});
export const validNum=v=>typeof v==='number'&&Number.isFinite(v);
/** Backend decimals are strings on purpose to preserve ledger arithmetic. Only presentation converts. */
export function ledgerNumber(raw){
  if(validNum(raw))return raw;
  if(typeof raw!=='string'||raw.length>70||!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(raw))return null;
  const n=Number(raw);return validNum(n)?n:null;
}
export function normalizedPortfolio(raw={}){
  const money=(...keys)=>ledgerNumber(keys.map(key=>raw[key]).find(v=>v!==undefined&&v!==null));
  const nonempty=(...keys)=>keys.map(k=>raw[k]).find(x=>x&&typeof x==='object');
  const sourcePositions=nonempty('open_positions','positions');
  const positions=Array.isArray(sourcePositions)?sourcePositions:sourcePositions?
    Object.entries(sourcePositions).map(([symbol,value])=>({symbol,...value})):null;
  return {...raw,cash:money('cash'),equity:money('equity'),realized_pnl:money('realized_pnl','realized'),
    unrealized_pnl:money('unrealized_pnl','unrealized'),day_pnl:money('day_pnl','daily_pnl'),fees:money('fees'),
    win_rate:money('win_rate'),max_drawdown:money('max_drawdown'),risk_utilization:money('risk_utilization'),
    open_positions:positions,equity_curve:seqArray(raw.equity_curve).map(row=>ledgerNumber(row?.equity??row)).filter(validNum),
    history:seqArray(raw.history??raw.closed_trades)};
}
export const seqArray=v=>Array.isArray(v)?v:[];
export const plain=(v,fallback='—')=>typeof v==='string'&&v.trim()?v.trim():fallback;
export const metric=(n,d=2)=>validNum(n)?new Intl.NumberFormat('de-AT',{maximumFractionDigits:d}).format(n):'—';
export const stamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Intl.DateTimeFormat('de-AT',{
  timeZone:'Europe/Vienna',dateStyle:'short',timeStyle:'short'}).format(new Date(v)):'—';
export function statusText(value){
  const k=typeof value==='string'?value.toLowerCase():'';
  switch(k){
    case 'running':case 'analyzing':case 'working':case 'analysiert':return 'Analysiert';
    case 'ready':case 'idle':case 'bereit':return 'Bereit';
    case 'queued':return 'In der Warteschlange';
    case 'offline':return 'Offline';
    case 'waiting':return 'Wartet';
    case 'sent':case 'received':return 'Gesendet';
    case 'ok':case 'done':case 'completed':case 'committed':return 'Abgeschlossen';
    case 'paused':case 'stopped':case 'pausiert':return 'Pausiert';
    case 'disabled':return 'Deaktiviert';
    case 'blocked':return 'Blockiert';
    case 'error':case 'failed':return 'Fehler';
    default:return k?String(value).slice(0,30):'Noch kein Status';
  }
}
export function eventText(event){
  const p=event?.payload??{};
  for(const key of ['text','message','detail','reason','summary','note'])
    if(typeof p[key]==='string'&&p[key].trim())return p[key].trim().slice(0,1500);
  return '';
}
export function deskMessages(events){
  return seqArray(events).filter(event=>eventText(event)&&(
    /chat|message|analysis|agent\.(?:report|task|result|critique|review)|decision\.(?:created|reviewed)/i.test(event.type)
  )).slice(-100);
}
export function validCandles(rows){
  const valid=new Map();
  for(const x of seqArray(rows)){
    if(!x||typeof x.time!=='string'||!Number.isFinite(Date.parse(x.time)))continue;
    if(![x.open,x.high,x.low,x.close].every(n=>validNum(n)&&n>0)||
       x.high<Math.max(x.open,x.close)||x.low>Math.min(x.open,x.close))continue;
    const time=Date.parse(x.time);
    valid.set(time,{...x,volume:validNum(x.volume)&&x.volume>=0?x.volume:null});
  }
  return [...valid.entries()].sort((a,b)=>a[0]-b[0]).slice(-36).map(([,row])=>row);
}
export function normalizeAgentEdit(draft){
  const numbers={interval_seconds:[60,86400],max_tokens:[64,1500],budget_daily_usd:[0,100]};
  const model=plain(draft?.model,'').slice(0,60),system_prompt=plain(draft?.system_prompt,'').slice(0,3000);
  if(!/^[A-Za-z0-9.:_-]+$/.test(model))throw Error('Bitte einen gültigen Modellnamen eingeben.');
  const result={enabled:draft.enabled===true,model,system_prompt};
  for(const [key,[lo,hi]] of Object.entries(numbers)){
    const raw=String(draft[key]??'').trim().replace(',','.');
    if(!/^\d+(?:\.\d+)?$/.test(raw))throw Error('Bitte gültige Zahlen für Intervall, Tokens und Budget eingeben.');
    const n=Number(raw);
    if(!validNum(n)||n<lo||n>hi||(key!=='budget_daily_usd'&&!Number.isSafeInteger(n)))
      throw Error('Intervall, Tokens oder Budget liegen außerhalb des zulässigen Bereichs.');
    result[key]=n;
  }
  if(Array.isArray(draft.permissions)){
    const allowed=['read_market','analyze','read_news'];
    result.permissions=allowed.filter(value=>draft.permissions.includes(value));
  }
  return result;
}

const messengerDay=new Intl.DateTimeFormat('de-AT',{timeZone:'Europe/Vienna',dateStyle:'medium'});
const messengerClock=new Intl.DateTimeFormat('de-AT',{timeZone:'Europe/Vienna',hour:'2-digit',minute:'2-digit'});
export function messengerRows(events){
  let previous=null;
  return events.map(event=>{
    const actorId=event.payload?.actor==='user'?'user':event.actor;
    const mine=actorId==='user',date=new Date(event.at??'');
    const valid=Number.isFinite(date.getTime());
    const day=valid?messengerDay.format(date):'',time=valid?messengerClock.format(date):'';
    const newDay=day!==previous?.day;
    const row={event,actorId,mine,day,time,newDay,showSender:!mine&&(newDay||actorId!==previous?.actorId)};
    previous=row;
    return row;
  });
}
