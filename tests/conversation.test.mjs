import test from 'node:test';
import assert from 'node:assert/strict';
import { routeConversation, remoteHistory } from '../src/core/conversation.js';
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
