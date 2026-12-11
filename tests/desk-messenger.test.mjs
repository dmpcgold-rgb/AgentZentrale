import assert from 'node:assert/strict';
import test from 'node:test';
import {messengerRows} from '../src/core/desk-v2-model.js';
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
