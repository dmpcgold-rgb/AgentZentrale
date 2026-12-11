import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deskBrief,priceLine} from '../src/core/trading-desk-board.js';

test('price chart uses exactly the supplied closes in chronological order',()=>{
  const points=priceLine([15,12,17],100,60);
  assert.deepEqual(points.map(p=>p.x),[4,50,96]);
  assert.ok(points[1].y>points[0].y&&points[2].y<points[0].y);
  assert.deepEqual(priceLine([7,7],100,60).map(p=>p.y),[30,30]);
  for(const input of [[],[5],[5,NaN],[5,0]])assert.deepEqual(priceLine(input,100,60),[]);
});

test('desk renders six ordered roles and never fabricates absent context',()=>{
  const brief=deskBrief({roles:[{label:'Kontrolle',state:'Datierung OK',detail:'Schlusswert'},
    {label:'Scanner',state:'Beobachtet',detail:'Kein vergleichbares Volumen in dieser Quelle.'}]});
  assert.deepEqual(brief.roles.map(r=>r.label),['Scanner','News','Trader','Risiko','Kontrolle','Skeptiker']);
  assert.deepEqual(brief.checks.map(r=>r.state),['Belegt','Offen','Offen','Offen']);
  assert.equal(brief.volume,null);
  assert.deepEqual(brief.news,[]);
});

test('measured volume and current news stay distinctly labelled',()=>{
  const brief=deskBrief({roles:[{label:'Scanner',state:'Auffällig',detail:'Letzter Handelstag +1,2 %. Volumen 1,6× Basis.'},
    {label:'News',state:'Meldungen da',detail:'Keine nachgewiesene Kursursache.'},
    {label:'Risiko',state:'Erhöht',detail:'VIX 31'}],candidates:[{title:'Bericht'}]});
  assert.equal(brief.volume,'1,6');
  assert.deepEqual(brief.checks.map(r=>r.state),['Offen','Belegt','Kontext','Erhöht']);
});

import {DESK_SEATS,deskDecision,deskLight,deskQuestion,watchlistAssetDesk} from '../src/core/trading-desk-board.js';
test('reference cockpit has six separate roles and is read-only',()=>{
  assert.deepEqual(DESK_SEATS.map(x=>x.id),['volume','news','entry','exit','risk','skeptic']);
  assert.equal(deskDecision('KAUFEN'),'Filter erfüllt');
  assert.equal(deskDecision('WARTEN'),'Warten');
  assert.equal(deskLight('2026-12-11T21:00:00Z'),'night');
  assert.equal(deskLight('2026-12-11T09:00:00Z'),'day');
  assert.equal(deskLight('0 seconds ago'),null);
});
test('a watchlist quote never serves as volume, price history, or entry evidence',()=>{
  const row={kind:'stock',isin:'US0000000000',name:'Test AG',last:25,asOf:'2026-12-11',value:100000,change:4};
  const asset=watchlistAssetDesk(row,false);
  assert.equal(asset.verdict,'WARTEN');
  assert.equal(asset.turnover,100000);
  assert.deepEqual(asset.points,[]);
  assert.equal(deskBrief(asset).volume,null);
  assert.match(deskQuestion(deskBrief(asset),asset,'Volumen?').answer,/Geldumsatz.+kein gehandeltes Stückvolumen/i);
  assert.match(deskQuestion(deskBrief(asset),asset,'Risiko?').answer,/keine titelspezifische/i);
  assert.match(deskQuestion(deskBrief(asset),asset,'Ausstieg?').answer,/kein echter/i);
  assert.equal(watchlistAssetDesk(row,true).turnover,null);
  assert.equal(watchlistAssetDesk({...row,stale:true},false).change,null);
  assert.deepEqual(watchlistAssetDesk({...row,kind:'etf'},false).points,[]);
});
