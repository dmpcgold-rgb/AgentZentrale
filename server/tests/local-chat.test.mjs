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
test('question echoes including old Android history are retried once without carrying an assistant echo forward',async()=>{
  const question='Gut wie groß ist der Mond';
  const echo='Gut, wie groß ist der Mond? 😊';
  const correction='Der Mond hat einen Durchmesser von rund 3.475 Kilometern.';
  const history=[];
  let attempt;
  const bodies=[];
  const chat=createLocalChat(async(endpoint,options)=>{
    assert.match(endpoint,/^http:\/\/agentzentrale-ai:8080\//);
    bodies.push({request:JSON.parse(options.body), signal:options.signal});
    return Response.json({choices:[{message:{content:attempt++%2===0?echo:correction}}]});
  });
  for (const [message,historicalEcho] of [[question,echo],['Das frag ich dich 😂','Gut, wie groß ist der Mond? 😂'],['Antworte',echo]]) {
    attempt=0;
    const start=bodies.length;
    assert.equal(await chat.generate([...history,{role:'user',content:message}]),correction);
    assert.equal(bodies.length,start+2);
    const [first,retry]=bodies.slice(start);
    assert.equal(first.signal,retry.signal);
    assert.equal(retry.request.messages.at(-1).content,question);
    assert.ok(!JSON.stringify(retry.request.messages).includes('😊'));
    assert.ok(!first.request.messages.some(x=>x.role==='assistant'));
    assert.ok(!retry.request.messages.some(x=>x.role==='assistant'));
    history.push({role:'user',content:message},{role:'assistant',content:historicalEcho});
  }
});
test('a persistent echo becomes a clear limitation, not a third call or repeated question',async()=>{
  let calls=0;
  const chat=createLocalChat(async()=>{
    calls++;
    return Response.json({choices:[{message:{content:'Deine Frage lautet: Wie alt ist der Mond?'}}]});
  });
  assert.equal(await chat.generate([{role:'user',content:'Wie alt ist der Mond?'}]),'Darauf habe ich gerade keine verlässliche Antwort.');
  assert.equal(calls,2);
});
test('a legitimate short answer is not mistaken for an echo',async()=>{
  let calls=0;
  const chat=createLocalChat(async()=>{
    calls++;
    return Response.json({choices:[{message:{content:'Grün.'}}]});
  });
  const result=await chat.generate([
    {role:'user',content:'Meine Lieblingsfarbe ist Grün.'},{role:'assistant',content:'Verstanden.'},
    {role:'user',content:'Welche Farbe habe ich genannt?'}
  ]);
  assert.equal(result,'Grün.');
  assert.equal(calls,1);
});
