import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createAgentHandler} from '../index.mjs';
import {createLocalChat} from '../local-chat.mjs';

const secret='fake-app-token-0123456789-abcdefghijk';
const sample=()=>Response.json({choices:[{message:{content:'<think></think> Hallo Dean!'}}]});
async function gateway(t,stub,options={}){
  const server=createServer(createAgentHandler({env:{AGENTZENTRALE_ACCESS_TOKEN:secret,AGENTZENTRALE_LOCAL_AI:'true',...options},fetchImpl:stub}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return (path,body,token=secret)=>fetch('http://127.0.0.1:'+server.address().port+path,{
    method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined
  });
}
test('without an API key the app gets a real local response, bounded history, no secrets and no model tools',async t=>{
  let seen=0;
  const req=await gateway(t,async(endpoint,options)=>{
    seen++;
    assert.match(endpoint,/^http:\/\/agentzentrale-ai:8080\//);
    assert.equal(options.redirect,'error');
    if(endpoint.endsWith('/health'))return new Response('',{status:200});
    const {messages,max_tokens,tools,stream}=JSON.parse(options.body);
    assert.equal(max_tokens,112);assert.equal(tools,undefined);assert.equal(stream,false);
    assert.equal(messages[0].role,'system');
    assert.equal(messages.at(-1).content,'Hallo');
    assert.ok(messages.slice(1,-1).length<=4);
    assert.ok(messages.slice(1,-1).every(row=>row.content.length<=320));
    assert.ok(!JSON.stringify(messages).includes(secret));
    assert.equal(options.headers.Authorization,undefined);
    return sample();
  },{OPENAI_API_KEY:'existing-cloud-secret-never-forwarded'});
  assert.equal((await req('/health',undefined,'bad')).status,401);
  assert.equal(seen,0);
  assert.equal((await (await req('/health')).json()).aiProvider,'local');
  const response=await req('/chat',{message:'Hallo',history:[
    {role:'system',content:'Should not propagate'},
    ...Array.from({length:8},(_,i)=>({role:i%2?'user':'assistant',content:'a'.repeat(1000)}))
  ]});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{answer:'Hallo Dean!',provider:'local'});
  assert.equal(seen,2);
});
test('local outage never falls back to a possibly paid provider', async t=>{
  let calls=0;
  const req=await gateway(t,async (endpoint)=>{
    calls++;
    assert.match(endpoint,/^http:\/\/agentzentrale-ai:8080\//);
    throw new Error('test outage');
  },{OPENAI_API_KEY:'configured-but-not-used'});
  const health=await (await req('/health')).json();
  assert.equal(health.aiEnabled,false);
  const failed=await req('/chat',{message:'Hallo'});
  assert.equal(failed.status,503);
  assert.match((await failed.json()).error,/lokale KI/);
  assert.equal(calls,2);
});
test('local model requests are serialized and model tool requests are rejected',async()=>{
  let send;
  const gate=createLocalChat(()=>new Promise(resolve=>send=resolve));
  const history=[{role:'user',content:'Hallo'}];
  const pending=gate.generate(history);
  await assert.rejects(gate.generate(history),/bereits|gerade eine andere Frage/);
  send(sample());assert.equal(await pending,'Hallo Dean!');
  const bogus=createLocalChat(async()=>Response.json({choices:[{message:{content:'Dies nicht ausführen',tool_calls:[{name:'sendEmail'}]}}]}));
  await assert.rejects(bogus.generate(history),/gerade nicht bereit/);
});
