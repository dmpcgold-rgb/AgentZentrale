import {once} from 'node:events';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDeskSidecar} from '../trading-desk-sidecar.mjs';
test('read-only sidecar fails closed and forwards bearer only to exact loopback health',async t=>{
  const token='Bearer local-test-token-minimum-length';
  let calls=0;
  const server=createDeskSidecar({gateway:'http://127.0.0.1:8787',
    monitor:{snapshot:()=>({checkedAt:'2026-12-11T13:00:00Z'})},fetcher:async(url,options)=>{
      calls++;
      assert.equal(url,'http://127.0.0.1:8787/health');
      assert.equal(options.redirect,'error');
      return new Response(null,{status:options.headers.authorization===token?200:401});
    }});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  assert.equal((await fetch(base+'/market/desk')).status,401);
  assert.equal((await fetch(base+'/market/desk',{method:'POST'})).status,404);
  assert.equal(calls,0);
  assert.equal((await fetch(base+'/market/desk',{headers:{authorization:token+'-wrong'}})).status,401);
  for(const path of ['/','/market/desk']){
    const result=await fetch(base+path,{headers:{authorization:token}});
    assert.equal(result.status,200);
    assert.equal((await result.json()).checkedAt,'2026-12-11T13:00:00Z');
  }
  assert.throws(()=>createDeskSidecar({gateway:'http://localhost.example:8787'}));
});
