import {normalizeNativeFcmToken} from '../core/desk-push.js';
const SAFE_SEGMENT=/^[A-Za-z0-9._~-]+$/;
const TOKEN=/^[\x21-\x7e]{24,512}$/;
const TIMEOUT=12_000;
const LIMIT=2_000_000;
export const DESK_V2_ROOT='/v1/desk';
export const DESK_CONNECTION_STATES=Object.freeze({
  idle:'Nicht verbunden',connecting:'Verbinde …',live:'Server verbunden',polling:'Server verbunden · Abfrage',
  offline:'Verbindung unterbrochen',blocked:'Zugriff gesperrt',
});

export class DeskApiError extends Error {
  constructor(code,message,status=0){super(message);this.name='DeskApiError';this.code=code;this.status=status;}
}
export function normalizeDeskCredentials(url,token){
  const value=typeof url==='string'?url.trim().replace(/\/+$/,''):'';
  let parsed;
  try { parsed=new URL(value); } catch{}
  const expected=/^https:\/\/[A-Za-z0-9.-]+(?::\d{2,5})?(?:\/[A-Za-z0-9._~-]+)*$/;
  if(!parsed||!expected.test(value)||parsed.username||parsed.password||parsed.search||parsed.hash||
    !parsed.hostname.includes('.')||/^(localhost|127\.|0\.0\.0\.0|169\.254\.)/i.test(parsed.hostname)||
    value.replace(/^https:\/\//,'').split('/').slice(1).some(part=>!SAFE_SEGMENT.test(part)||part==='.'||part==='..'))
    throw new DeskApiError('invalid_url','Bitte die private HTTPS-Adresse des Trading-Desk-Servers eingeben.');
  const secret=typeof token==='string'?token.trim():'';
  if(!TOKEN.test(secret))throw new DeskApiError('invalid_token','Bitte den vollständigen Desk-Zugriffsschlüssel eingeben.');
  return {url:value,token:secret};
}
function verifyResponse(payload){
  if(!payload||typeof payload!=='object'||Array.isArray(payload))
    throw new DeskApiError('invalid_response','Der Desk hat keine gültigen Serverdaten gesendet.');
  return payload;
}
function fixedRoot(root){
  if(typeof root!=='string'||!/^\/[a-z0-9]+(?:[\/-][a-z0-9]+)*$/i.test(root))throw Error('Invalid desk route prefix');
  return root;
}

/** Dedicated HTTPS transport. No live orders, no token in URLs, no automatic retries for writes. */
let counter=0;
export function deskRequestId(){
  if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();
  counter=(counter+1)%0x10000;
  return 'android-'+Date.now().toString(36)+'-'+counter.toString(36)+'-'+Math.random().toString(36).slice(2,12);
}
function cursor(after){return Number.isSafeInteger(after)&&after>=0?after:0;}
function actionId(requestId){
  if(typeof requestId!=='string'||!SAFE_SEGMENT.test(requestId)||requestId.length<8||requestId.length>80)
    throw new DeskApiError('input','Ungültige Vorgangsnummer.');
  return requestId;
}

export function createDeskApi(config,{fetcher=globalThis.fetch,WebSocketImpl=globalThis.WebSocket,
  timeout=TIMEOUT,root=DESK_V2_ROOT}={}){
  const {url,token}=normalizeDeskCredentials(config?.url,config?.token);
  const base=url+fixedRoot(root),headers={Authorization:'Bearer '+token,Accept:'application/json'};
  async function request(path,{method='GET',body,health=false}={}){
    const origin=health?url:base;
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),timeout);
    try {
      const result=await fetcher(origin+path,{method,signal:controller.signal,redirect:'error',credentials:'omit',
        headers:body!==undefined?{...headers,'Content-Type':'application/json'}:headers,
        body:body===undefined?undefined:JSON.stringify(body)});
      if(result.redirected||(typeof result.url==='string'&&result.url&&!result.url.startsWith(origin+'/')))
        throw new DeskApiError('redirect','Weiterleitung vom Trading-Desk abgelehnt.');
      if(result.status===401||result.status===403)throw new DeskApiError('auth','Desk-Zugriffsschlüssel nicht akzeptiert.',result.status);
      if(result.status===404)throw new DeskApiError('missing','Die Trading-Desk-v2-API ist an dieser Adresse nicht verfügbar.',404);
      if(result.status===409)throw new DeskApiError('conflict','Der Server hat die Änderung wegen eines anderen aktuellen Zustands abgelehnt.',409);
      if(result.status===429)throw new DeskApiError('limited','Der Server hat seine Anfragengrenze erreicht.',429);
      if(!result.ok)throw new DeskApiError('http','Trading-Desk-Server meldet einen Fehler ('+result.status+').',result.status);
      const declared=Number(result.headers?.get?.('content-length'));
      if(declared>LIMIT)throw new DeskApiError('too_large','Die Serverantwort war zu groß.');
      const text=await result.text();
      if(text.length>LIMIT)throw new DeskApiError('too_large','Die Serverantwort war zu groß.');
      let payload;
      try{payload=JSON.parse(text);}catch{throw new DeskApiError('invalid_response','Der Desk hat kein gültiges JSON gesendet.');}
      return verifyResponse(payload);
    } catch(err){
      if(err instanceof DeskApiError)throw err;
      if(err?.name==='AbortError')throw new DeskApiError('timeout','Zeitüberschreitung beim Trading-Desk.');
      throw new DeskApiError('network','Trading-Desk-Server nicht erreichbar.');
    } finally {clearTimeout(timer);}
  }
  function socket(after=0){
    if(typeof WebSocketImpl!=='function')return null;
    // React Native supplies native headers via the third parameter. No query token fallback.
    return new WebSocketImpl(base.replace(/^https:/,'wss:')+'/ws?after='+cursor(after),[],{headers});
  }
  return {
    health:()=>request('/health',{health:true}),
    snapshot:()=>request('/state'),
    tick:symbol=>request('/tick?symbol='+encodeURIComponent(symbol)),
    events:(after=0)=>request('/events?after='+cursor(after)),
    chat:(message,target,requestId=deskRequestId())=>{
      const text=typeof message==='string'?message.trim():'';
      if(!text||text.length>1000||target&&(!SAFE_SEGMENT.test(target)||target.length>40))
        throw new DeskApiError('invalid_message','Bitte eine Nachricht mit maximal 1.000 Zeichen eingeben.');
      return request('/chat',{method:'POST',body:{text,target:target||'all',request_id:actionId(requestId)}});
    },
    analyse:(symbol,requestId=deskRequestId())=>{
      if(typeof symbol!=='string'||!symbol||symbol.length>16||!/^[A-Za-z0-9._:/-]+$/.test(symbol))
        throw new DeskApiError('input','Ungültiges Handelssymbol.');
      return request('/analyses',{method:'POST',body:{symbol,request_id:actionId(requestId)}});
    },
    switchMode:(mode)=>{
      if(!['paper','observe'].includes(mode))throw new DeskApiError('mode','Nur Paper und Beobachtung sind erlaubt.');
      return request('/control',{method:'POST',body:{mode}});
    },
    setRunning:(running)=>{
      if(typeof running!=='boolean')throw new DeskApiError('input','Ungültiger Serverzustand.');
      return request('/control',{method:'POST',body:{running}});
    },
    configureAgent:(id,config)=>{
      if(typeof id!=='string'||!SAFE_SEGMENT.test(id)||id.length>40||!config||typeof config!=='object'||Array.isArray(config))
        throw new DeskApiError('input','Ungültige Agentenkonfiguration.');
      const out={};
      for(const field of ['enabled','system_prompt','model','interval_seconds','max_tokens','budget_daily_usd','permissions'])
        if(Object.prototype.hasOwnProperty.call(config,field))out[field]=config[field];
      if(!Object.keys(out).length)throw new DeskApiError('input','Keine zulässige Einstellung verändert.');
      return request('/agents/'+id,{method:'PATCH',body:out});
    },
    registerPush:token=>request('/push/devices',{method:'POST',body:{token:normalizeNativeFcmToken(token)}}),
    removePush:token=>request('/push/devices',{method:'DELETE',body:{token:normalizeNativeFcmToken(token)}}),
    testPush:token=>request('/push/test',{method:'POST',body:{token:normalizeNativeFcmToken(token)}}),
    socket,
  };
}

export function asDeskSnapshot(payload){
  const s=verifyResponse(payload);
  const mode=s.mode;
  if(!['paper','observe'].includes(mode)||s.live_available!==false)
    throw new DeskApiError('mode','Dieser Server liefert keinen sicheren Paper- oder Beobachtungsmodus.');
  if(s.version!==2||typeof s.running!=='boolean'||!Array.isArray(s.agents)||!Array.isArray(s.quotes))
    throw new DeskApiError('invalid_response','An der Adresse wurde kein vollständiger Trading-Desk gefunden.');
  return s;
}

export function mergeDeskEvents(previous,incoming){
  const out=new Map(previous.map(e=>[e.seq,e]));
  if(Array.isArray(incoming))for(const event of incoming){
    if(!event||!Number.isSafeInteger(event.seq)||event.seq<1||typeof event.type!=='string'||
      typeof event.at!=='string'||!Number.isFinite(Date.parse(event.at))||!event.payload||
      typeof event.payload!=='object'||Array.isArray(event.payload))continue;
    if(!out.has(event.seq))out.set(event.seq,event);
  }
  return [...out.values()].sort((a,b)=>a.seq-b.seq).slice(-200);
}

export const NEXT_DESK_RECONNECT=Object.freeze([1_500,3_000,6_000,12_000,24_000,45_000]);
/** A socket is an invalidation hint; only an authenticated snapshot supplies state. */
export function watchDesk(api,{onState,onSnapshot,onEvents,onError},{
  setTimer=setTimeout,clearTimer=clearTimeout,pollMs=20_000,
}={}){
  let closed=true,version=0,ws=null,poll=null,retry=null,debounce=null,attempt=0,seq=0;
  let connected=false,authenticated=false,events=[],after=0;
  const clear=timer=>{if(timer!==null)clearTimer(timer);};
  function state(name){if(!closed)onState?.(name);}
  function scheduleRead(ms){
    clear(poll);poll=setTimer(()=>{poll=null;void refresh();},ms);
  }
  function ingest(incoming){
    const changed=mergeDeskEvents(events,incoming);
    if(changed.length===events.length&&changed.at(-1)?.seq===events.at(-1)?.seq)return;
    events=changed;
    after=events.at(-1)?.seq??after;
    if(!closed)onEvents?.(events);
  }
  async function refresh(){
    if(closed)return null;
    const generation=version,ticket=++seq;
    try{
      const required=asDeskSnapshot(await api.snapshot());
      let timeline=null;
      try{timeline=await api.events(after);}catch(problem){if(problem?.code==='auth')throw problem;}
      const latest=required;
      if(closed||generation!==version||ticket!==seq)return null;
      authenticated=true;
      onSnapshot?.(latest);
      ingest(timeline?.events);
      onError?.(null);
      state(connected?'live':'polling');
      if(!ws&&retry===null)connect(generation);
      scheduleRead(pollMs);
      return latest;
    } catch(error){
      if(closed||generation!==version||ticket!==seq)return null;
      authenticated=false;
      onError?.(error);
      if(['auth','mode','missing'].includes(error?.code)){
        connected=false;
        if(ws){const prior=ws;ws=null;prior.close();}
        clear(retry);retry=null;
        state('blocked');
      }else{
        state('offline');
        scheduleRead(Math.min(pollMs,NEXT_DESK_RECONNECT[Math.min(attempt++,NEXT_DESK_RECONNECT.length-1)]));
      }
      return null;
    }
  }
  function connect(generation){
    if(closed||generation!==version||ws||!authenticated)return;
    try{ws=api.socket(after);}catch{ws=null;}
    if(!ws)return;
    const socket=ws;
    socket.onopen=()=>{
      if(closed||generation!==version||socket!==ws)return;
      connected=true;attempt=0;state('live');void refresh();
    };
    socket.onmessage=event=>{
      if(closed||generation!==version||socket!==ws||typeof event?.data!=='string'||event.data.length>20_000)return;
      let info;try{info=JSON.parse(event.data);}catch{return;}
      if(!info||!Number.isSafeInteger(info.seq)||typeof info.type!=='string')return;
      // Do not advance the REST cursor from a non-contiguous WS event.
      if(info.seq===after+1)ingest([info]);
      if(debounce!==null)return;
      debounce=setTimer(()=>{debounce=null;void refresh();},300);
    };
    const lost=()=>{
      if(closed||generation!==version||socket!==ws)return;
      ws=null;connected=false;
      try{socket.close();}catch{}
      state(authenticated?'polling':'offline');
      clear(retry);retry=setTimer(()=>{retry=null;void refresh();},
        NEXT_DESK_RECONNECT[Math.min(attempt++,NEXT_DESK_RECONNECT.length-1)]);
    };
    socket.onerror=lost;socket.onclose=lost;
  }
  function stop(){
    closed=true;version++;connected=false;authenticated=false;attempt=0;
    [poll,retry,debounce].forEach(clear);poll=retry=debounce=null;
    if(ws){const prior=ws;ws=null;try{prior.close();}catch{}}
  }
  function start(){
    if(!closed)return;
    version++;closed=false;state('connecting');void refresh();
  }
  return {start,stop,refresh};
}
