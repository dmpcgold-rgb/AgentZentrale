import test from 'node:test';
import assert from 'node:assert/strict';
import { routeConversation, remoteHistory } from '../src/core/conversation.js';
import { inspectWorkspace } from '../src/core/local-workspace.js';
import { initialState, updateState } from '../src/core/engine.js';

const task = (id,title,done) => ({id,title,done,createdAt:'2026-12-10T12:00:00Z'});
const base = {
  ...initialState(),
  tasks:[task('1','Rechnung prüfen',false),task('2','Rechnung bezahlen',false),task('3','Post holen',true)],
  notes:[{id:'4',content:'Wien: Ordner für Plan A'},{id:'5',content:'Privater Test zu Einkauf'}],
};
const ask = (text,data=base) => inspectWorkspace(routeConversation(text,true),data);

test('natural German workspace commands never go to the gateway', () => {
  for (const q of ['Was steht an?','Zeig mir alle Aufgaben','Zeig mir erledigte Aufgaben',
    'Welche Aufgaben habe ich noch?', 'Was muss ich noch machen?', 'Was habe ich zu Wien notiert?',
    'Suche in meinen Notizen nach Einkauf','Markiere die Aufgabe Rechnung prüfen als erledigt',
    'Aufgabe erledigt: Rechnung prüfen','Wieder öffnen: Post holen']) {
    assert.equal(routeConversation(q,true).action,'workspace',q);
    assert.deepEqual(routeConversation(q,false),routeConversation(q,true),q);
  }
  assert.equal(routeConversation('Wer hat die Dampfmaschine erfunden?',true).action,'remote');
  assert.equal(routeConversation('Aufgabe: Licht reparieren',true).action,'local');
  assert.equal(routeConversation('Notiz: Licht reparieren',true).action,'local');
  assert.equal(routeConversation('E-Mail: Wichtige Änderung',true).action,'local');
});

test('open, uppercase complete filter and bounded notes remain readable without mutations', () => {
  const snapshot = JSON.stringify(base);
  assert.deepEqual(ask('Was steht an?').entries.map(t=>t.id),['1','2']);
  assert.deepEqual(ask('Alle Aufgaben').entries.map(t=>t.id),['1','2','3']);
  assert.deepEqual(ask('Zeig mir ERLEDIGTE Aufgaben').entries.map(t=>t.id),['3']);
  assert.deepEqual(ask('Was habe ich über WIEN notiert?').entries,[{id:'4',text:base.notes[0].content}]);
  assert.equal(ask('Suche in meinen Notizen nach xyz').count,0);
  assert.equal(ask('Meine Notizen',{notes:Array.from({length:10},(_,i)=>({id:String(i),content:'Eintrag'}))}).entries.length,6);
  assert.equal(JSON.stringify(base),snapshot);
  assert.deepEqual(remoteHistory([{scope:'remote',role:'user',content:'Hallo'},
    {scope:'local',role:'assistant',content:'Privater Inhalt'}]),[{role:'user',content:'Hallo'}]);
});

test('exact candidates beat partial matches and duplicate names remain distinct', () => {
  assert.deepEqual(ask('Erledigt: Rechnung').entries.map(t=>t.id),['1','2']);
  assert.deepEqual(ask('Markiere „Rechnung prüfen“ als erledigt.').entries.map(t=>t.id),['1']);
  assert.equal(ask('Erledigt: Post holen').empty,'Diese Aufgabe ist schon erledigt.');
  assert.deepEqual(ask('Wieder öffnen: Post holen').entries.map(t=>t.id),['3']);
  assert.equal(ask('Erledigt: ').count,0);
  assert.deepEqual(ask('Erledigt: Rechnung prüfen',{...base,tasks:[...base.tasks,task('6','Rechnung prüfen',false)]}).entries.map(t=>t.id),['1','6']);
});

test('tap changes exactly one task with an idempotent audit and no external side effects', () => {
  const item=ask('Erledigt: Rechnung prüfen').entries[0];
  const event={type:'SET_TASK_DONE_FROM_CHAT',id:item.id,expectedTitle:item.text,
    expectedDone:item.expectedDone,done:item.done,eventId:'confirmed',at:'2026-12-10T14:00:00Z'};
  const after=updateState(base,event);
  assert.deepEqual(after.tasks.map(x=>[x.id,x.done]),[['1',true],['2',false],['3',true]]);
  assert.equal(after.events.length,1);
  assert.equal(after.chat.at(-1).scope,'local');
  assert.equal(after.chat.at(-1).status,'Erledigt');
  assert.deepEqual(remoteHistory(after.chat),[]);
  assert.equal(after.notes,base.notes);
  assert.equal(after.approvals,base.approvals);
  assert.equal(updateState(after,event),after);
  assert.equal(updateState(base,{...event,id:'deleted'}),base);
  assert.equal(updateState(base,{...event,expectedTitle:'Titel geändert'}),base);
  assert.equal(updateState(base,{...event,done:'done'}),base);
});
