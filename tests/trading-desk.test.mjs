import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tradingDesk} from '../src/core/trading-desk.js';
const now=new Date('2026-12-11T13:30:00Z');
const rows=[
  {id:'NASDAQCOM',asOf:'2026-12-10',last:105,day1:1.2,day5:3.2,day20:5,sma:101,points:[99,100,105]},
  {id:'VIXCLS',asOf:'2026-12-10',last:16},
];
test('six roles; positive daily closes without volume never propose a buy',()=>{
  const desk=tradingDesk({rows},'NASDAQCOM',{now});
  assert.deepEqual(desk.roles.map(r=>r.label),['Scanner','News','Trader','Risiko','Kontrolle','Skeptiker']);
  assert.equal(desk.verdict,'WARTEN');
  assert.match(desk.reason,/Volumen/);
});
test('stale or cached data overrides synthetic positive volume',()=>{
  const withVolume=[{...rows[0],asOf:'2026-12-01',volume:200,volumeBaseline:100},rows[1]];
  assert.equal(tradingDesk({rows:withVolume},'NASDAQCOM',{now}).verdict,'WARTEN');
  assert.equal(tradingDesk({rows,unavailable:['NASDAQCOM']},'NASDAQCOM',{now}).roles[4].state,'Blockiert');
});
test('high volatility vetoes a fresh positive simulation',()=>{
  const strong=[{...rows[0],volume:200,volumeBaseline:100},{...rows[1],last:32}];
  assert.equal(tradingDesk({rows:strong},'NASDAQCOM',{now}).verdict,'LASSEN');
});
test('demo is explicit, never uses news or links as evidence, and never modifies data',()=>{
  const original=JSON.stringify(rows);
  const desk=tradingDesk({rows},'ATX',{now,demo:true});
  assert.equal(desk.verdict,'KAUFEN');
  assert.equal(desk.demo,true);
  assert.equal(desk.roles[0].url,null);
  assert.equal(desk.candidates.length,0);
  assert.equal(JSON.stringify(rows),original);
});
test('fresh economic news needs approved host, timestamp, and available feed',()=>{
  const date='2026-12-11T12:00:00Z';
  const news=[{title:'A',date,feed:'ard-business',link:'https://www.tagesschau.de/wirtschaft/a.html'},
    {title:'B',date,feed:'ard-business',link:'https://example.com/a.html'},
    {title:'C',date:'2026-12-12T10:00:00Z',feed:'ard-business',link:'https://tagesschau.de/wirtschaft/c.html'}];
  assert.deepEqual(tradingDesk({rows,news},'NASDAQCOM',{now}).candidates.map(x=>x.title),['A']);
  assert.equal(tradingDesk({rows,news,unavailable:['ard-business']},'NASDAQCOM',{now}).candidates.length,0);
});
