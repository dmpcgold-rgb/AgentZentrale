import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRelay} from '../private-chat-relay.mjs';
const token='Bearer fake-test-token-123456789012345';
async function open(t,mode,fetchImpl){
 const server=createServer(createRelay({mode,modelHost:'172.31.0.7',fetchImpl}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 return (path,options={})=>fetch('http://127.0.0.1:'+server.address().port+path,options);
}
test('source authentication is reused, model never receives token or gets tools',async t=>{
 let count=0;
 const req=await open(t,'chat',async(url,options)=>{
  count++;
  if(url==='http://127.0.0.1:8787/health'){
   assert.equal(options.headers.Authorization,token);
   assert.equal(options.redirect,'error');
   return Response.json({online:true});
  }
  assert.equal(url,'http://172.31.0.7:8080/v1/chat/completions');
  assert.equal(options.headers.Authorization,undefined);
  assert.equal(JSON.parse(options.body).messages.at(-1).content,'Grüß dich');
  assert.equal(JSON.parse(options.body).tools,undefined);
  return Response.json({choices:[{message:{content:'Hallo!'}}]});
 });
 assert.equal((await req('/chat',{method:'POST'})).status,401);
 assert.equal((await req('/westbahn/run',{method:'POST',headers:{Authorization:token}})).status,404);
 assert.equal(count,0);
 const sent=await req('/',{method:'POST',headers:{Authorization:token},body:JSON.stringify({message:'Grüß dich'})});
 assert.deepEqual(await sent.json(),{answer:'Hallo!',provider:'local'});
 assert.equal(count,2);
});
test('health retains original capabilities but reports real local model status',async t=>{
 const req=await open(t,'health',async(url)=>{
  if(url==='http://127.0.0.1:8787/health')return Response.json({online:true,aiEnabled:false,githubWriteEnabled:false});
  assert.equal(url,'http://172.31.0.7:8080/health');
  return Response.json({status:'ok'});
 });
 const r=await req('/health',{headers:{Authorization:token}});
 assert.deepEqual(await r.json(),{online:true,aiEnabled:true,githubWriteEnabled:false,aiProvider:'local'});
});
test('auth errors and method failures never contact the model',async t=>{
 const req=await open(t,'chat',async(url)=>{
  assert.equal(url,'http://127.0.0.1:8787/health');
  return new Response('',{status:401});
 });
 assert.equal((await req('/chat',{method:'POST',headers:{Authorization:token},body:'{}'})).status,401);
 assert.throws(()=>createRelay({mode:'chat',modelHost:'8.8.8.8'}),/Private model IP/);
});
