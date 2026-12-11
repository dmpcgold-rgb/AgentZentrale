import assert from 'node:assert/strict';
import test from 'node:test';
import {deskMessages,messengerRows} from '../src/core/desk-v2-model.js';
test('Desk messenger keeps confirmed order, groups agent bursts and splits at Vienna midnight',()=>{
  const events=[{seq:5,actor:'trader',at:'2026-12-11T22:58:00Z'},{seq:6,actor:'trader',at:'2026-12-11T22:59:00Z'},
    {seq:7,actor:'trader',at:'2026-12-11T23:00:00Z'},{seq:8,actor:'trader',payload:{actor:'user'},at:'2026-12-11T23:01:00Z'},
    {seq:9,actor:'trader',at:'2026-12-11T23:02:00Z'}];
  const rows=messengerRows(events);
  assert.deepEqual(rows.map(r=>r.event.seq),[5,6,7,8,9]);
  assert.deepEqual(rows.map(r=>r.showSender),[true,false,true,false,true]);
  assert.deepEqual(rows.map(r=>r.newDay),[true,false,true,false,false]);
  assert.deepEqual(rows.map(r=>r.mine),[false,false,false,true,false]);
  assert.equal(rows[2].time,'00:00');
  assert.equal(rows[3].actorId,'user');
});
test('Desk messenger tolerates a legacy event without a timestamp',()=>{
  const [row]=messengerRows([{seq:1,actor:'news'}]);
  assert.equal(row.day,'');assert.equal(row.time,'');assert.equal(row.showSender,true);
});

test('Messenger uses confirmed desk messages, not unrelated ledger records',()=>{
  const events=[{seq:1,type:'ledger.write',actor:'trader',at:'2026-12-11T20:00:00Z',payload:{text:'Not a desk message'}},
    {seq:2,type:'chat.message',actor:'user',at:'2026-12-11T20:01:00Z',payload:{text:'Frage'}},
    {seq:3,type:'agent.report',actor:'news',at:'2026-12-11T20:02:00Z',payload:{text:'Belegte Meldung'}}];
  assert.deepEqual(messengerRows(deskMessages(events)).map(r=>r.event.seq),[2,3]);
});
