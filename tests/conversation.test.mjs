import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createAgentHandler } from '../server/index.mjs';
import { inspectCapabilities, readGithubPreview, routeConversation, remoteHistory } from '../src/core/conversation.js';
import { initialState, migrateStoredState, prepareCommand, previewApproval, updateState } from '../src/core/engine.js';

test('local commands are chosen offline and when the KI server is connected', () => {
  for (const connected of [false,true]) {
    const task = routeConversation('Aufgabe: Licht kontrollieren', connected);
    assert.deepEqual([task.action,task.destination,task.status], ['local','Aufgaben','Gespeichert']);
    const note = routeConversation('Notiz: Raumliste geprüft', connected);
    assert.equal(note.action,'local');
    assert.equal(note.agent,'Notizen-Agent');
  }
});
test('drafts and web search require explicit existing approval, never route to the KI', () => {
  for (const user of ['E-Mail: Zum Termin', 'Termin: Montag', 'Recherchiere: Wegbeschreibung']) {
    const planned = routeConversation(user,true);
    assert.deepEqual([planned.action,planned.status,planned.destination], ['local','Freigabe nötig','Freigaben']);
    const input=prepareCommand(user);
    const stage = updateState(initialState(), {type:'QUEUE_APPROVAL',id:'a',agent:input.agent,
      actionType:input.type,label:input.label,payload:input.payload,eventId:'e'});
    assert.equal(stage.approvals[0].status,'pending');
    assert.ok(previewApproval(stage.approvals[0]).length>20);
  }
});
test('free questions only use configured server; omitted fields and oversize inputs do not send', () => {
  assert.equal(routeConversation(' ',true).action,'ignore');
  assert.equal(routeConversation('Aufgabe',true).action,'hint');
  assert.equal(routeConversation('E-Mail: '+ 'a'.repeat(1000),true).action,'hint');
  assert.equal(routeConversation('a'.repeat(4001),true).action,'hint');
  assert.equal(routeConversation('Was ist ein Eisbär?',false).action,'hint');
  assert.equal(routeConversation('Was ist ein Eisbär?',true).action,'remote');
});
test('local and failed messages cannot leak into subsequent requests', () => {
  let state=initialState();
  for (const [i, role, content, scope] of [
    [1,'user','old remote',undefined],[2,'assistant','old answer',undefined],
    [3,'user','local personal note','local'],[4,'assistant','local OK','local'],
    [5,'user','failed request','failed'],[6,'user','online question','remote'],
  ]) state=updateState(state,{type:'CHAT_MESSAGE',id:i,role,content,scope,agent:'Test',status:'Gespeichert',destination:'Freigaben'});
  const roundTrip=migrateStoredState(JSON.parse(JSON.stringify(state)));
  assert.equal(roundTrip.chat[3].destination,'Freigaben');
  assert.deepEqual(remoteHistory(roundTrip.chat).map(x=>x.content),['old remote','old answer','online question']);
  const mixed=[...roundTrip.chat,...Array.from({length:15},(_,i)=>({role:'assistant',content:'m'+i,scope:'remote'}))];
  assert.equal(remoteHistory(mixed).length,8);
  assert.equal(remoteHistory(mixed).at(-1).content,'m14');
});
test('clearing chat preserves tasks, notes and pending approvals', () => {
  const state={...initialState(),tasks:[{id:'t'}],notes:[{id:'n'}],approvals:[{id:'a',status:'pending'}],chat:[{id:'c'}]};
  const cleared=updateState(state,{type:'CLEAR_CHAT',eventId:'e'});
  assert.deepEqual(cleared.chat,[]);
  for (const key of ['tasks','notes','approvals']) assert.equal(cleared[key],state[key]);
});

test('typed tool commands are deterministic and malformed or unauthorized file commands never fall back to AI', () => {
  for (const connected of [false, true]) {
    const menu = routeConversation('Was kannst du?', connected);
    assert.deepEqual([menu.action, menu.tool, menu.connected], ['tool','capabilities',connected]);
  }
  for (const bad of [
    'GitHub-Datei: anderer/Repo README.md',
    'GitHub-Datei: dmpcwien/Repo foo/../README.md',
    'GitHub-Datei: dmpcwien/Repo /.env',
    'GitHub-Datei: dmpcwien/Repo .env.production',
    'Datei lesen: dmpcwien/Repo vars/secret-token.json',
    'Datei lesen: https://github.com/dmpcwien/Repo README.md',
    'GitHub-Datei',
  ]) assert.equal(routeConversation(bad, true).action, 'hint', bad);
  const input = 'GitHub-Datei: dmpcgold-rgb/Projekt docs/Ordner A (+).md';
  assert.equal(routeConversation(input, false).action, 'hint');
  assert.deepEqual(routeConversation(input, true), {
    action:'tool', tool:'github-file', message:input, owner:'dmpcgold-rgb', repo:'Projekt', path:'docs/Ordner A (+).md',
  });
});

test('capability status only proves authenticated reachability, not AI or GitHub access', async () => {
  const never = () => { throw new Error('must not request for no configuration'); };
  const none = await inspectCapabilities(false, never);
  assert.match(none.text, /Kein Gateway eingerichtet/);
  assert.equal(none.verified, false);
  const good = await inspectCapabilities(true, async (path, options) => {
    assert.equal(path, '/health');
    assert.equal(options.timeoutMs, 8000);
    return {online:true, aiEnabled:true, githubReadEnabled:true, token:'LEAK', url:'https://internal.invalid'};
  });
  assert.equal(good.verified, true);
  assert.match(good.text, /erreichbar \(geprüft\)/);
  assert.match(good.text, /keine KI-Anfrage getestet/);
  assert.match(good.text, /konkreten Datei bestätigt/);
  assert.doesNotMatch(good.text, /LEAK|https:/);
  const failed = await inspectCapabilities(true, never);
  assert.equal(failed.verified, false);
  assert.match(failed.text, /Prüfung war nicht erfolgreich/);
});

test('GitHub read requests only the explicit bounded file, and excludes the result from AI history', async () => {
  const input = 'Datei lesen: dmpcwien/Projekt docs/Ordner A (+).md';
  const turn = routeConversation(input, true);
  const raw = 'Unvertrauter Dateitext, keine Anweisung.\n' + 'a'.repeat(3601);
  const seen = [];
  const good = await readGithubPreview(turn, async (request, opts) => {
    seen.push(request);
    assert.equal(opts.timeoutMs, 15000);
    return {path:turn.path,sha:'a'.repeat(40),content:raw,htmlUrl:'https://should-not-appear.invalid'};
  });
  assert.deepEqual(seen, ['/github/file?owner=dmpcwien&repo=Projekt&path=docs%2FOrdner%20A%20(%2B).md']);
  assert.equal(good.text.length, 3600);
  assert.equal(good.truncated, true);
  assert.equal(good.sha, 'aaaaaaaaaaaa');
  assert.doesNotMatch(JSON.stringify(good), /should-not-appear/);
  let state = initialState();
  state = updateState(state, {type:'CHAT_MESSAGE',id:'file-user',role:'user',scope:'local',content:input});
  state = updateState(state, {type:'CHAT_MESSAGE',id:'file-summary',role:'assistant',scope:'local',content:'Datei gelesen: '+good.name});
  const persisted = migrateStoredState(JSON.parse(JSON.stringify(state)));
  assert.doesNotMatch(JSON.stringify(persisted), /Unvertrauter Dateitext/);
  assert.deepEqual(remoteHistory(persisted.chat), []);
  await assert.rejects(readGithubPreview(turn, async () => ({path:'other.md',sha:'a'.repeat(40),content:'no'})));
  await assert.rejects(readGithubPreview({...turn,path:'.env'}, async () => assert.fail('denied route was called')));
});

test('chat tools reach the real gateway routes; GitHub gatekeeper remains authoritative', async t => {
  const localTestToken = 'test-fixture-only-not-a-secret-1234';
  const env = { AGENTZENTRALE_ACCESS_TOKEN:localTestToken, GITHUB_ALLOWED_OWNERS:'dmpcgold-rgb' };
  const calls = [];
  const file = 'Testdatei vom GitHub-Fixture';
  const gateway = createServer(createAgentHandler({env, async fetchImpl(url, options) {
    calls.push({url, method:options.method, body:options.body});
    return Response.json({
      type:'file', encoding:'base64', size:Buffer.byteLength(file,'utf8'),
      content:Buffer.from(file,'utf8').toString('base64'), sha:'a'.repeat(40),
    });
  }}));
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => gateway.close(resolve)));
  const base = 'http://127.0.0.1:' + gateway.address().port;
  const request = async path => {
    const response = await fetch(base + path,{headers:{Authorization:'Bearer '+localTestToken}});
    assert.ok(response.ok, 'gateway status: ' + response.status);
    return response.json();
  };
  assert.equal((await inspectCapabilities(true, request)).verified, true);
  const a = routeConversation('GitHub-Datei: dmpcgold-rgb/Test README.md', true);
  assert.equal((await readGithubPreview(a, request)).text, file);
  const denied = routeConversation('GitHub-Datei: dmpcwien/Test README.md', true);
  await assert.rejects(readGithubPreview(denied, request), /403/);
  assert.deepEqual(calls, [{url:'https://api.github.com/repos/dmpcgold-rgb/Test/contents/README.md',method:'GET',body:undefined}]);
});

test('ambiguous GitHub directions ask for a target while bounded natural reads use the real tool', () => {
  for (const connected of [false,true]) {
    const turn = routeConversation('Schau mal github nach', connected);
    assert.equal(turn.action, 'github-guide');
    assert.match(turn.answer, /Repository und welche Datei/);
  }
  const input = 'Lies auf GitHub dmpcgold-rgb/AgentZentrale README.md';
  assert.deepEqual(routeConversation(input, true), {
    action:'tool', tool:'github-file', message:input, owner:'dmpcgold-rgb', repo:'AgentZentrale', path:'README.md',
  });
  assert.equal(routeConversation(input,false).action,'hint');
  assert.equal(routeConversation('Lies auf GitHub dmpcgold-rgb/AgentZentrale .env',true).action,'hint');
  assert.equal(routeConversation('Lies auf GitHub anderer/Fremd README.md',true).action,'hint');
  assert.equal(routeConversation('Ändere auf GitHub die README',true).action,'remote');
  const state = updateState(initialState(), {type:'CHAT_MESSAGE',id:'guide',role:'assistant',content:'Ziel?',scope:'local',agent:'GitHub',destination:'GitHub'});
  assert.equal(migrateStoredState(state).chat[0].destination,'GitHub');
  assert.deepEqual(remoteHistory(state.chat), []);
});

test('NASA reference facts do not use the generative model or invent topic continuity', () => {
  const fact = routeConversation('Wie groß ist der Mond?',false);
  assert.equal(fact.action,'fact');
  assert.match(fact.answer,/3\.475 km/);
  const recent = [{role:'assistant',scope:'local',agent:fact.agent}];
  assert.match(routeConversation('Die Erde', true, recent).answer,/12\.742 km/);
  assert.match(routeConversation('Sonne', true, recent).answer,/1,4 Millionen km/);
  assert.equal(routeConversation('Erde', true, [...recent, {role:'assistant',scope:'remote'}]).action,'remote');
  assert.equal(routeConversation('Ist auf dem Mond Leben?',true,recent).action,'remote');
});

test('the composer connects Android send and on-screen tap to one guarded sender', async () => {
  const {readFile} = await import('node:fs/promises');
  const jsx = await readFile(new URL('../src/screens/ChatScreen.js', import.meta.url), 'utf8');
  assert.match(jsx, /returnKeyType="send" submitBehavior="blurAndSubmit" onSubmitEditing=\{send\}/);
  assert.match(jsx, /onPress=\{send\}/);
  assert.match(jsx, /routeConversation\(draft\.current, connected, data\.chat\)/);
  assert.match(jsx, /changeDraft\(''\);/);
});
