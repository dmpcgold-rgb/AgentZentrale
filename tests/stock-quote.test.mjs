import test from 'node:test';
import assert from 'node:assert/strict';
import { routeConversation, remoteHistory } from '../src/core/conversation.js';
import { readViennaStockClose, fetchStockClose, formatStockClose } from '../src/core/stock-quote.js';

const sample='Datum;Schlusspreis\n"09.12.2026";"122,2600"\n"10.12.2026";"118,1000"\n"11.12.2026";"99,0000"';

test('video requests take the tool route without a gateway or sending an LLM request',()=>{
  let turn=routeConversation('Sag mir Aktien Kurs', true);
  assert.equal(turn.action,'stock-guide');
  assert.match(turn.answer,/Welche Aktie/);
  const recent=[{role:'assistant',agent:'Markt-Agent',status:turn.status,scope:'local',at:new Date().toISOString()}];
  assert.equal(routeConversation('Nividia', true,recent).action,'stock-quote');
  assert.equal(routeConversation('Aktienkurs von NVDA?',false).symbol,'NVDA');
  assert.equal(routeConversation('MSFT',true,recent).status,'Quelle nicht verfügbar');
  assert.deepEqual(remoteHistory(recent),[]);
  assert.notEqual(routeConversation('Soll ich Nvidia kaufen?',true).action,'stock-quote');
  assert.equal(routeConversation('Marktüberblick',true).action,'market');
});
test('date and currency distinguish Vienna close from a US real-time quote',()=>{
  let quote=readViennaStockClose(sample,new Date('2026-12-10T19:00:00Z'));
  assert.equal(quote.price,118.1);
  assert.equal(quote.date,'2026-12-10');
  assert.match(formatStockClose(quote),/118,10.*Wiener Börse/);
  assert.equal(readViennaStockClose(sample,new Date('2026-12-10T12:00:00Z')).price,122.26);
  assert.throws(()=>readViennaStockClose(sample,new Date('2027-01-02T18:00:00Z')),/aktuellen/);
  assert.throws(()=>readViennaStockClose('<html>no quote</html>'),/Format/);
});
test('anonymous GET has a fixed official destination and bounded payload',async()=>{
  const now=new Date('2026-12-10T19:00:00Z');
  const q=await fetchStockClose({now,fetcher:async(url,init)=>{
    assert.match(url,/^https:\/\/www\.wienerborse\.at\/aktien-global-market\/nvidia-corp-US67066G1040\/historische-daten\/\?c48840/);
    assert.equal(init.credentials,'omit');
    return {ok:true,text:async()=>sample};
  }});
  assert.equal(q.price,118.1);
  await assert.rejects(fetchStockClose({now,fetcher:async()=>({ok:false})}),/Kursquelle/);
});
