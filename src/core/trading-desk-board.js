const finite=Number.isFinite;
const LABELS=['Scanner','News','Trader','Risiko','Kontrolle','Skeptiker'];

export function deskBrief(desk){
  const supplied=Array.isArray(desk?.roles)?desk.roles:[];
  const roles=LABELS.map(label=>supplied.find(role=>role?.label===label&&
    typeof role.detail==='string'&&typeof role.state==='string')??{
    label,state:'Offen',detail:'Kein bestätigter Bericht für diese Rolle.'
  });
  const volume=roles[0].state==='Datenlücke'?null:roles[0].detail.match(/\bVolumen ([\d,]+)× Basis\./)?.[1]??null;
  const news=Array.isArray(desk?.candidates)?desk.candidates:[];
  return {roles,volume,news,checks:[
    {label:'Kurs und Handelsdatum',state:roles[4].state==='Datierung OK'?'Belegt':'Offen',detail:roles[4].detail},
    {label:'Vergleichbares Volumen',state:volume?'Belegt':'Offen',detail:roles[0].detail},
    {label:'Wirtschaftsmeldungen',state:news.length?'Kontext':'Offen',detail:roles[1].detail},
    {label:'Marktrisiko',state:roles[3].state==='Geprüft'?'Geprüft':roles[3].state==='Erhöht'?'Erhöht':'Offen',detail:roles[3].detail}
  ]};
}

// Plot only real closes. A missing or malformed sequence is not fabricated.
export function priceLine(points,width,height){
  if(!Array.isArray(points)||!finite(width)||!finite(height)||width<20||height<20)return [];
  const values=points.slice(-21);
  if(values.length<2||values.some(v=>!finite(v)||v<=0))return [];
  const min=Math.min(...values),max=Math.max(...values);
  return values.map((v,i)=>({
    x:4+i*(width-8)/(values.length-1),
    y:max===min?height/2:height-6-(v-min)/(max-min)*(height-12),
  }));
}

export const DESK_SEATS=Object.freeze([
  {id:'volume',name:'Volumen',color:'#376ACC',role:'Scanner'},
  {id:'news',name:'News',color:'#A07606',role:'News'},
  {id:'entry',name:'Einstieg',color:'#158372',role:'Trader'},
  {id:'exit',name:'Ausstieg',color:'#AD4A50',role:'Kontrolle'},
  {id:'risk',name:'Risiko',color:'#5D667A',role:'Risiko'},
  {id:'skeptic',name:'Skeptiker',color:'#704ABC',role:'Skeptiker'},
]);

const amount=(n,d=2)=>Number.isFinite(n)?n.toLocaleString('de-AT',{maximumFractionDigits:d}):'—';
const decisionCopy=Object.freeze({KAUFEN:'Filter erfüllt',WARTEN:'Warten',LASSEN:'Lassen'});
export const deskDecision=verdict=>decisionCopy[verdict]??'Offen';

export function deskLight(at){
  if(typeof at!=='string'||!Number.isFinite(Date.parse(at)))return null;
  const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Vienna',hour:'2-digit',
    hourCycle:'h23'}).format(new Date(at)));
  return Number.isFinite(hour)?hour>=7&&hour<19?'day':'night':null;
}

/** Watchlist supplies a single delayed quote and money turnover, not an OHLC or volume series. */
export function watchlistAssetDesk(row,stale){
  if(!row||!['stock','etf'].includes(row.kind)||typeof row.name!=='string')return null;
  const priced=Number.isFinite(row.last)&&row.last>0&&typeof row.asOf==='string'&&
    /^\d{4}-\d{2}-\d{2}$/.test(row.asOf)&&Number.isFinite(Date.parse(row.asOf));
  const fresh=priced&&!stale&&!row.stale;
  const turnover=fresh&&Number.isFinite(row.value)&&row.value>0?row.value:null;
  const daily=fresh&&Number.isFinite(row.change)?row.change:null;
  const source=row.kind==='stock'?'https://www.wienerborse.at/marktdaten/statistiken/tagesstatistiken/tagesstatistik-download/':
     'https://www.wienerborse.at/exchange-traded-funds/';
  const reason=!fresh?'Kein aktuell bestätigter Kursstand.':'Ein einzelner Kursstand reicht nicht für ein belegtes Ein- oder Ausstiegssignal.';
  return {id:row.isin,name:row.name,asOf:priced?row.asOf:null,last:priced?row.last:null,
    change:daily,turnover,points:[],candidates:[],verdict:'WARTEN',reason,unit:row.kind,
    roles:[
      {label:'Scanner',state:!fresh?'Datenlücke':'Beobachtet',detail:turnover!==null?
        'Geldumsatz laut Wiener Börse: '+amount(turnover,0)+' EUR. Kein gehandeltes Stückvolumen und kein Vergleichswert.':
        'Kein bestätigter Geldumsatz für den Kursstand.',url:source},
      {label:'News',state:'Offen',detail:'Keine geprüfte Meldung zu diesem Titel und keine belegte Kursursache.'},
      {label:'Trader',state:'Offen',detail:daily===null?'Keine bestätigte Tagesänderung.':
        'Zum Vortag '+(daily>0?'+':'')+amount(daily)+' %. Daraus ergibt sich kein Einstiegssignal.'},
      {label:'Risiko',state:'Offen',detail:'Keine titelspezifische Risikobewertung ohne bestätigten Kursverlauf.'},
      {label:'Kontrolle',state:fresh?'Datierung OK':'Blockiert',detail:priced?
        'Stand '+row.asOf+(row.time?' '+row.time:'')+(fresh?' · nicht live.':' · gespeichert oder nicht bestätigt.'):
        'Kein verwertbarer Kursstand.',url:source},
      {label:'Skeptiker',state:'WARTEN',detail:reason},
    ]};
}
export function deskQuestion(brief,desk,raw){
  const q=typeof raw==='string'?raw.trim().slice(0,160).toLowerCase():'';
  if(!q)return null;
  let id;
  if(/risik|vix|schwank/.test(q))id='risk';
  else if(/news|meldung|nachricht|ursach/.test(q))id='news';
  else if(/volumen|umsatz|scanner/.test(q))id='volume';
  else if(/ausstieg|aussteigen|exit/.test(q))id='exit';
  else if(/einstieg|einsteigen|trend/.test(q))id='entry';
  else if(/warum|kritik|urteil|jetzt|skepti/.test(q))id='skeptic';
  else return {role:'Desk',answer:'Frag nach Volumen, News, Einstieg, Ausstieg, Risiko oder dem Desk-Urteil.'};
  const seat=DESK_SEATS.find(item=>item.id===id);
  const proof=brief.roles.find(item=>item.label===seat.role);
  return {role:seat.name,answer:id==='exit'?'Kein echter Ein- oder Ausstieg in der App. '+(proof?.detail??''):
    id==='skeptic'?desk.reason??proof?.detail:proof?.detail??'Keine bestätigten Daten.'};
}
