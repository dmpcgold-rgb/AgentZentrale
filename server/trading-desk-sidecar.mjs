import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {createViennaWatchlist} from './vienna-watchlist.mjs';
import {createTradingDeskMonitor} from './trading-desk-monitor.mjs';

export function createDeskSidecar({gateway,monitor,fetcher=globalThis.fetch}){
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(gateway)||Number(new URL(gateway).port)>65535)
    throw Error('Lokaler Gateway erforderlich.');
  return createServer(async(req,res)=>{
    const send=(status,value)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(value));
    };
    if(req.url!=='/market/desk'&&req.url!=='/'||req.method!=='GET')return send(404,{error:'Unbekannter Endpunkt.'});
    const auth=req.headers.authorization;
    if(typeof auth!=='string'||!/^Bearer [\x21-\x7e]{24,512}$/i.test(auth))return send(401,{error:'Nicht autorisiert.'});
    try{
      const response=await fetcher(gateway+'/health',{headers:{authorization:auth},
        method:'GET',redirect:'error',signal:AbortSignal.timeout(2500)});
      const success=response.status===200;
      await response.body?.cancel();
      if(!success)return send(response.status===401||response.status===403?401:503,{error:'Prüfung nicht verfügbar.'});
      return send(200,monitor.snapshot());
    }catch{return send(503,{error:'Privater Gateway nicht erreichbar.'});}
  });
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const monitor=createTradingDeskMonitor({enabled:true,watchlist:createViennaWatchlist(),file:process.env.MARKET_DESK_STATE,
    onError:msg=>console.error(msg)});
  const service=createDeskSidecar({gateway:process.env.DOT_MARKET_GATEWAY,monitor});
  service.listen(8799,'127.0.0.1',()=>monitor.start());
}
