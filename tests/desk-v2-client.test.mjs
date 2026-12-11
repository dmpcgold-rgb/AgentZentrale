import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDeskApi,asDeskSnapshot,mergeDeskEvents,watchDesk,normalizeDeskCredentials} from '../src/api/desk-v2.js';
import {deskMessages,normalizeAgentEdit,validCandles} from '../src/core/desk-v2-model.js';

const config={url:'https://desk.example.at',token:'testing-desk-token-only-123456'};
const state={version:2,mode:'paper',running:true,health:{db:true,queue:true},agents:[],quotes:[],live_available:false};
const at='2026-12-11T17:00:00Z';
const one={seq:1,type:'chat.message',actor:'trader',at,status:'sent',payload:{text:'Befund aus vorhandenen Kursdaten.'}};
const two={...one,seq:2,actor:'risk'};
const fourth={...one,seq:4,actor:'scanner'};
const receipt=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json'}});
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('state, events, writes and socket use fixed server endpoints and never expose token in URL or bodies',async()=>{
  const requests=[];
  class Socket{constructor(...a){this.args=a;}}
  const api=createDeskApi(config,{WebSocketImpl:Socket,fetcher:async(url,options)=>{
    requests.push({url,...options});
    return receipt(url.endsWith('/state')?state:{accepted:true});
  }});
  await api.health();
  assert.equal(asDeskSnapshot(await api.snapshot()).mode,'paper');
  await api.events(12);await api.chat(' Prüf bitte. ','risk','test-action-123');
  await api.analyse('ETH-USD','request-aaaa');await api.switchMode('observe');await api.setRunning(false);
  await api.configureAgent('risk',{enabled:false,token:'undesired-key',model:'local'});
  const socket=api.socket(12);
  assert.deepEqual(requests.map(r=>r.url.replace(config.url,'')),['/health','/v1/desk/state','/v1/desk/events?after=12',
    '/v1/desk/chat','/v1/desk/analyses','/v1/desk/control','/v1/desk/control','/v1/desk/agents/risk']);
  requests.forEach(r=>{assert.equal(r.redirect,'error');assert.equal(r.headers.Authorization,'Bearer '+config.token);
    assert.ok(!r.url.includes(config.token));assert.ok(!r.body?.includes(config.token));});
  assert.deepEqual(JSON.parse(requests[3].body),{text:'Prüf bitte.',target:'risk',request_id:'test-action-123'});
  assert.deepEqual(JSON.parse(requests[7].body),{enabled:false,model:'local'});
  assert.equal(socket.args[0],'wss://desk.example.at/v1/desk/ws?after=12');
  assert.equal(socket.args[2].headers.Authorization,'Bearer '+config.token);
  assert.equal(api.placeOrder,undefined);
  assert.throws(()=>api.switchMode('live'),{code:'mode'});
  assert.throws(()=>api.analyse('INVALID SYMBOL','request-bbbb'),{code:'input'});
  assert.equal(requests.length,8);
});

test('reject insecure addresses, data shape, service errors and any live capability',async()=>{
  for(const url of ['http://desk.example.at','https://a@desk.example.at','https://127.0.0.1','https://desk.example.at/..','https://desk.example.at?token=forbidden'])
    assert.throws(()=>normalizeDeskCredentials(url,config.token),{code:'invalid_url'});
  assert.throws(()=>normalizeDeskCredentials(config.url,'123'),{code:'invalid_token'});
  assert.throws(()=>asDeskSnapshot({...state,mode:'live'}),{code:'mode'});
  assert.throws(()=>asDeskSnapshot({...state,live_available:true}),{code:'mode'});
  assert.throws(()=>asDeskSnapshot({...state,agents:null}),{code:'invalid_response'});
  const statuses=[[401,'auth'],[403,'auth'],[404,'missing'],[409,'conflict'],[429,'limited']];
  for(const [status,code] of statuses){
    let calls=0;
    const api=createDeskApi(config,{fetcher:async()=>{calls++;return receipt({error:'secret not echoed'},status);}});
    await assert.rejects(api.snapshot(),err=>err.code===code&&!err.message.includes('secret not echoed'));
    assert.equal(calls,1);
  }
  const redirect=createDeskApi(config,{fetcher:async()=>({ok:true,status:200,redirected:true})});
  await assert.rejects(redirect.snapshot(),{code:'redirect'});
});

test('aggressive reconnect cannot lose committed chat or repeat writes',async()=>{
  const calls=[],states=[],received=[],timers=new Map(),sockets=[];
  let missed=[one],socketNo=0;
  const api={snapshot:async()=>state,events:async n=>{calls.push(n);return {events:missed.filter(e=>e.seq>n)};},
    socket:n=>{const ws={at:n,close(){this.closed=true;}};sockets.push(ws);return ws;}};
  const watch=watchDesk(api,{onState:s=>states.push(s),onEvents:x=>received.push(x.map(e=>e.seq))},
    {setTimer:(fn,delay)=>{timers.set(++socketNo,{fn,delay});return socketNo;},clearTimer:i=>timers.delete(i)});
  watch.start();await flush();
  assert.deepEqual(received,[[1]]);assert.equal(sockets[0].at,1);
  sockets[0].onopen();await flush();
  missed=[one,two,{...two,seq:3},fourth];
  sockets[0].onmessage({data:JSON.stringify(fourth)});
  assert.equal(received.at(-1).at(-1),1); // non-contiguous WS cannot skip seq 2/3.
  const wake=[...timers.values()].find(x=>x.delay===300);wake.fn();await flush();
  assert.deepEqual(received.at(-1),[1,2,3,4]);
  sockets[0].onclose();
  const retry=[...timers.values()].find(x=>x.delay===1500);retry.fn();await flush();
  assert.equal(sockets[1].at,4);assert.ok(states.includes('live'));
  watch.stop();assert.equal(sockets[1].closed,true);assert.ok(calls.every(n=>n>=0));
});

test('empty data stays empty; candles and chat require source records; edits reject crossed data types',()=>{
  assert.equal(validCandles([]).length,0);
  assert.deepEqual(validCandles([{time:at,open:12,close:10,high:8,low:3,volume:0}]),[]);
  const candle=validCandles([{time:at,open:12,close:10,high:13,low:9,volume:null}]);
  assert.equal(candle[0].volume,null);
  assert.deepEqual(mergeDeskEvents([one],[one,two,{},null]).map(e=>e.seq),[1,2]);
  assert.deepEqual(deskMessages([{...one,type:'order.status'},two]),[two]);
  assert.equal(normalizeAgentEdit({enabled:true,model:'local',system_prompt:'Audit',interval_seconds:'120',max_tokens:'250',budget_daily_usd:'0'}).budget_daily_usd,0);
  assert.throws(()=>normalizeAgentEdit({model:'local',system_prompt:'Audit',interval_seconds:'',max_tokens:'250',budget_daily_usd:'0'}),/gültige Zahlen/);
});

import {normalizedPortfolio} from '../src/core/desk-v2-model.js';
test('real ledger precision encoding stays visible without zero-filling unknown values',()=>{
  const p=normalizedPortfolio({cash:'10000.00000',equity:null,realized:'0.124000',
    daily_pnl:'-0.034',unrealized:'',win_rate:'0.750',max_drawdown:'0.02',risk_utilization:null,
    positions:{'BTC/EUR':{quantity:'1.020000',stop_loss:'2'}},
    equity_curve:[{equity:'9999.99'},{equity:'NaN'}],closed_trades:[{symbol:'BTC/EUR',realized:'1'}]});
  assert.equal(p.cash,10000);
  assert.equal(p.equity,null);
  assert.equal(p.realized_pnl,.124);
  assert.equal(p.day_pnl,-.034);
  assert.equal(p.unrealized_pnl,null);
  assert.equal(p.win_rate,.75);
  assert.equal(p.risk_utilization,null);
  assert.equal(p.open_positions[0].symbol,'BTC/EUR');
  assert.deepEqual(p.equity_curve,[9999.99]);
  assert.equal(p.history.length,1);
});
