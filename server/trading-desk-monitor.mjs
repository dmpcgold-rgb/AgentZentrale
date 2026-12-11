import {readFile,mkdir,rename,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {collectMarkets} from '../src/core/market.js';
import {DESK_MARKETS,tradingDesk} from '../src/core/trading-desk.js';

const EVERY=15*60_000, MAX_FILE=250_000;
const empty=()=>({checkedAt:null,desks:[],history:[],report:null});
export function createTradingDeskMonitor({enabled=false,file='./data/trading-desk.json',collect=collectMarkets,
  now=()=>new Date(),interval=EVERY,onError=()=>{},watchlist=null}={}){
  let pending,timer,ready,current=empty();
  const startRead=()=>ready??=(async()=>{
    try{
      const data=await readFile(file,'utf8');
      if(data.length>MAX_FILE)throw Error('Cache zu groß');
      const p=JSON.parse(data);
      if(Array.isArray(p.desks)&&Array.isArray(p.history)&&Number.isFinite(Date.parse(p.checkedAt)))current=p;
    }catch(error){if(error.code!=='ENOENT')onError('Trading-Desk-Cache konnte nicht geladen werden.');}
  })();
  async function check(){
    if(!enabled)return null;
    if(pending)return pending;
    pending=(async()=>{
      await startRead();
      const clock=now();
      const [report,assets]=await Promise.all([
        collect({now:clock,previous:current.report}),
        watchlist?.check().catch(()=>null),
      ]);
      const desks=DESK_MARKETS.map(f=>tradingDesk(report,f.id,{now:clock}));
      const history=current.history.map(item=>{
        if(item.review)return item;
        const desk=desks.find(d=>d.id===item.id);
        if(!desk?.asOf||desk.asOf<=item.asOf||desk.roles[4].state==='Blockiert'||!Number.isFinite(desk.last)||!(item.last>0))return item;
        return {...item,review:{asOf:desk.asOf,change:(desk.last/item.last-1)*100}};
      });
      for(const d of desks)if(d.asOf&&d.last>0&&d.roles[4].state!=='Blockiert'&&
        !history.some(h=>h.id===d.id&&h.asOf===d.asOf))
        history.push({id:d.id,asOf:d.asOf,last:d.last,verdict:d.verdict});
      const next={checkedAt:clock.toISOString(),desks,history:history.slice(-80),report,watchlist:assets??null};
      const data=JSON.stringify(next);
      if(data.length>MAX_FILE)throw Error('Trading-Desk-Daten zu groß.');
      await mkdir(dirname(file),{recursive:true,mode:0o700});
      const tmp=file+'.writing';
      await writeFile(tmp,data,{encoding:'utf8',mode:0o600});
      await rename(tmp,file);
      current=next;
      return snapshot();
    })().finally(()=>{pending=null;});
    return pending;
  }
  function snapshot(){
    return {checkedAt:current.checkedAt,desks:current.desks,history:current.history,watchlist:current.watchlist??null,intervalMinutes:interval/60_000};
  }
  function start(){
    if(!enabled||timer)return;
    const run=()=>void check().catch(()=>onError('Trading-Desk-Abfrage fehlgeschlagen.'));
    timer=setInterval(run,interval);
    timer.unref?.();
    run();
  }
  function stop(){clearInterval(timer);timer=null;}
  return {enabled,check,snapshot,start,stop};
}
