/* Separate private transport for chat; no booking or write routes exist here. */
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { createLocalChat } from './local-chat.mjs';

const origin='http://127.0.0.1:8787';
export function createRelay({mode,modelHost,fetchImpl=fetch}={}){
  if (!['chat','health'].includes(mode)) throw Error('Invalid relay mode');
  if (!isIPv4(modelHost)||!(/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(modelHost))) throw Error('Private model IP required');
  const modelOrigin='http://'+modelHost+':8080';
  const chat=createLocalChat((url,options)=>{
    const u=new URL(url);
    if(u.origin!=='http://agentzentrale-ai:8080'||!['/health','/v1/chat/completions'].includes(u.pathname))throw Error('Unexpected backend');
    return fetchImpl(modelOrigin+u.pathname,{...options,redirect:'error'});
  });
  const reply=(res,code,data)=>{
    res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(JSON.stringify(data));
  };
  return async(req,res)=>{
    const method=mode==='chat'?'POST':'GET',route=mode==='chat'?'/chat':'/health';
    if(req.method!==method||!['/',route].includes(req.url))return reply(res,404,{error:'Unbekannter Endpunkt.'});
    const auth=req.headers.authorization;
    if(typeof auth!=='string'||auth.length>512||!/^Bearer [\x21-\x7e]{24,505}$/i.test(auth)){
      return reply(res,401,{error:'Nicht autorisiert.'});
    }
    try{
      // The existing private server keeps ownership of authentication. Its
      // bearer token is forwarded only to the same loopback gateway.
      const check=await fetchImpl(origin+'/health',{
        method:'GET',redirect:'error',headers:{Authorization:auth},
        signal:AbortSignal.timeout(4500)
      });
      if(check.status===401||check.status===403)return reply(res,check.status,{error:'Nicht autorisiert.'});
      if(check.status===429)return reply(res,429,{error:'Zu viele Anfragen. Versuch es später erneut.'});
      if(!check.ok)return reply(res,503,{error:'AgentZentrale ist kurz nicht erreichbar.'});
      const health=await check.json();
      if(health?.online!==true)return reply(res,503,{error:'AgentZentrale ist kurz nicht erreichbar.'});
      if(mode==='health')return reply(res,200,{...health,aiEnabled:await chat.available(),aiProvider:'local'});
      const chunks=[];let bytes=0;
      for await(const part of req){
        bytes+=part.length;
        if(bytes>60_000)return reply(res,413,{error:'Nachricht zu groß.'});
        chunks.push(part);
      }
      let parsed;
      try{parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return reply(res,400,{error:'Ungültige Nachricht.'});}
      const message=parsed?.message;
      if(typeof message!=='string'||message.trim()===''||message.length>4000)return reply(res,400,{error:'Ungültige Nachricht.'});
      const history=Array.isArray(parsed.history)?parsed.history.slice(-8).filter(m=>['user','assistant'].includes(m?.role)&&typeof m.content==='string'&&m.content.length<4000):[];
      const answer=await chat.generate([...history,{role:'user',content:message.trim()}]);
      return reply(res,200,{answer,provider:'local'});
    }catch(error){
      return reply(res,error?.status===429?429:503,{error:error?.status===429?'Die lokale KI beantwortet gerade eine andere Frage.':'Der private KI-Dienst ist kurz nicht erreichbar. Deine Nachricht bleibt gespeichert.'});
    }
  };
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const modelHost=process.env.AZ_RELAY_MODEL_HOST;
  for (const [mode,port] of [['chat',18787],['health',18788]]) {
    createServer({requestTimeout:48_000,headersTimeout:5_000},createRelay({mode,modelHost})).listen(port,'127.0.0.1');
  }
}
