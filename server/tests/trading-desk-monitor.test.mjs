import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createTradingDeskMonitor} from '../trading-desk-monitor.mjs';
import {createAgentHandler} from '../index.mjs';

test('deduplicates closes, checks next fresh close, survives restart, rejects cached reviews', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'desk-state-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'private.json');
  let date='2026-12-10',last=100,cached=false,calls=0;
  const now=()=>new Date('2026-12-11T22:00:00Z');
  const collect=async()=>{calls++;return {checkedAt:now().toISOString(),
    rows:[{id:'NASDAQCOM',asOf:date,last,day5:4,day20:5,sma:98}],news:[],
    unavailable:cached?['NASDAQCOM']:[]};};
  const monitor=createTradingDeskMonitor({enabled:true,file,now,collect});
  await Promise.all([monitor.check(),monitor.check()]);
  assert.equal(calls,1);
  assert.equal((await stat(file)).mode&0o777,0o600);
  await monitor.check();
  assert.equal(monitor.snapshot().history.length,1);
  date='2026-12-11';last=104;cached=true;
  const again=createTradingDeskMonitor({enabled:true,file,now,collect});
  await again.check();
  assert.equal(again.snapshot().history[0].review,undefined);
  cached=false;
  await again.check();
  const out=again.snapshot().history;
  assert.equal(out.length,2);
  assert.equal(out[0].review.asOf,date);
  assert.ok(Math.abs(out[0].review.change-4)<1e-8);
  assert.equal(JSON.parse(await readFile(file,'utf8')).history.length,2);
});

test('desk snapshot requires normal gateway auth; no order method and disabled by default',async t=>{
  const token='test-token-long-enough-for-gateway';
  const monitor={enabled:true,snapshot:()=>({checkedAt:'2026-12-11T22:00:00Z',history:[],desks:[]})};
  const server=createServer(createAgentHandler({env:{AGENTZENTRALE_ACCESS_TOKEN:token},tradingMonitor:monitor}));
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/market/desk';
  assert.equal((await fetch(url)).status,401);
  const headers={Authorization:'Bearer '+token};
  const r=await fetch(url,{headers});
  assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
  assert.equal((await r.json()).history.length,0);
  assert.equal((await fetch(url,{headers,method:'POST'})).status,404);
  assert.equal(createTradingDeskMonitor().enabled,false);
});
