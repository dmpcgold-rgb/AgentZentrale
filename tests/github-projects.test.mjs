import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { routeConversation, readGithubPreview } from '../src/core/conversation.js';
import { browseGithubRoot, searchGithubProjects } from '../src/core/github-projects.js';
import { createAgentHandler } from '../server/index.mjs';

test('German plain project names, explicit repositories and lists are routed without a model', () => {
  for (const input of ['GitHub-Projekt: Gym Coach','Schau mal GitHub nach Gym Coach','Such auf GitHub nach Gym Coach']) {
    assert.equal(routeConversation(input,true).query,'Gym Coach');
    assert.equal(routeConversation(input,false).action,'hint');
    assert.equal(routeConversation(input,true).tool,'github-project');
  }
  assert.equal(routeConversation('Zeig meine GitHub-Projekte',true).query,'');
  assert.equal(routeConversation('Zeig meine GitHub-Projekte von dmpcwien',true).owner,'dmpcwien');
  assert.equal(routeConversation('GitHub-Projekt: dmpcwien/Gym-Coach',true).tool,'github-root');
  assert.equal(routeConversation('GitHub-Projekt: fremd/Gym-Coach',true).action,'hint');
  assert.equal(routeConversation('GitHub-Projekt: dmpcwien/Gym-Coach/README.md',true).action,'hint');
  assert.equal(routeConversation('GitHub-Datei: dmpcwien/Gym-Coach README.md',true).tool,'github-file');
  assert.equal(routeConversation('Schau mal GitHub nach',true).action,'github-guide');
});

test('project lookup keeps query local, shows ambiguity and reports partial outages', async () => {
  const calls=[];
  const data = await searchGithubProjects(routeConversation('GitHub-Projekt: Gym Coach',true), async (path,options)=>{
    calls.push(path);
    assert.equal(options.timeoutMs,8000);
    return {repos:path.endsWith('dmpcwien')?[
      {name:'gym-coach-archive',private:false,description:'Do not display me'},
      {name:'Gym-Coach',private:false,defaultBranch:'main'},
      {name:'Gym-Coach',private:false,defaultBranch:'main'},
      {name:'Gym-Coach-Secret',private:true},
      {name:'../Gym-Coach',private:false},
    ]:[{name:'Gym-Coach',private:false,defaultBranch:'main'}]};
  });
  assert.deepEqual(calls,['/github/repos?owner=dmpcwien','/github/repos?owner=dmpcgold-rgb']);
  assert.deepEqual(data.entries.map(x=>[x.owner,x.repo]),[['dmpcgold-rgb','Gym-Coach'],['dmpcwien','Gym-Coach'],['dmpcwien','gym-coach-archive']]);
  assert.doesNotMatch(JSON.stringify(data),/Do not display me|Secret/);
  const partial=await searchGithubProjects(routeConversation('Zeig meine GitHub-Projekte',true),async p=>{
    if(p.endsWith('dmpcwien'))throw Error('offline');
    return {repos:[]};
  });
  assert.equal(partial.unavailable,1);
  assert.deepEqual(partial.entries,[]);
  await assert.rejects(searchGithubProjects(routeConversation('Zeig meine GitHub-Projekte',true), async()=>{throw Error('offline')}));
  await assert.rejects(browseGithubRoot({tool:'github-root',owner:'attacker',repo:'x'},()=>assert.fail('never send')));
});

test('real local gateway hands public list and verified root into a user-selected read, no write or AI', async t => {
  const token='test-fixture-only-not-a-secret-1234';
  const env={AGENTZENTRALE_ACCESS_TOKEN:token,GITHUB_ALLOWED_OWNERS:'dmpcwien'};
  const seen=[];
  const contents='Testdokument. Kein Modellaufruf.';
  const gateway=createServer(createAgentHandler({env,async fetchImpl(url,{method,body}){
    seen.push([new URL(url).pathname,method,body]);
    if(url.includes('/users/'))return Response.json([{name:'Gym-Coach',private:false,default_branch:'main'}]);
    if(url.endsWith('/contents'))return Response.json([
      {type:'dir',name:'docs',path:'docs'},
      {type:'file',name:'README.md',path:'README.md'},
      {type:'file',name:'.env',path:'.env'},{type:'file',name:'safe.md',path:'other.md'}
    ]);
    if(url.endsWith('/contents/README.md'))return Response.json({
      type:'file',size:Buffer.byteLength(contents),encoding:'base64',content:Buffer.from(contents).toString('base64'),sha:'b'.repeat(40)
    });
    assert.fail('Unexpected upstream: '+url);
  }}));
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>gateway.close(resolve)));
  const request=async path=>{
    const response=await fetch('http://127.0.0.1:'+gateway.address().port+path,{headers:{Authorization:'Bearer '+token}});
    if(!response.ok)throw Error('HTTP '+response.status);
    return response.json();
  };
  const pick=await searchGithubProjects(routeConversation('GitHub-Projekt: Gym Coach',true),request);
  assert.equal(pick.unavailable,1);
  assert.equal(pick.entries.length,1);
  const picked=pick.entries[0];
  const root=await browseGithubRoot({tool:'github-root',...picked},request);
  assert.deepEqual(root.entries,[{type:'file',name:'README.md'},{type:'dir',name:'docs'}]);
  assert.equal(seen.length,2,'A project tap must not automatically open any file');
  const doc=await readGithubPreview({tool:'github-file',...picked,path:root.entries[0].name},request);
  assert.equal(doc.text,contents);
  assert.deepEqual(seen.map(x=>x[0]),['/users/dmpcwien/repos','/repos/dmpcwien/Gym-Coach/contents','/repos/dmpcwien/Gym-Coach/contents/README.md']);
  assert.ok(seen.every(([,method,body])=>method==='GET'&&body===undefined));
});
