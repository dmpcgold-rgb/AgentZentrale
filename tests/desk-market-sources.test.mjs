import assert from 'node:assert/strict';
import test from 'node:test';
import {MARKET_VIEW_SOURCES,instrumentViewSources} from '../src/core/desk-market-sources.js';

test('lists the five distinct HTTPS sources without credentials or tracking parameters',()=>{
  const allowed=['www.wienerborse.at','www.finanzen.at','www.onvista.de','de.tradingview.com','www.boerse.de'];
  assert.equal(MARKET_VIEW_SOURCES.length,5);
  assert.deepEqual(MARKET_VIEW_SOURCES.map(item=>new URL(item.url).hostname),allowed);
  for (const item of MARKET_VIEW_SOURCES){
    const u=new URL(item.url);
    assert.equal(u.protocol,'https:');
    assert.equal(u.username+u.password,'');
    assert.ok(item.detail.length>20);
  }
});

test('direct MSCI World links never confuse the euro listing with the US ETF',()=>{
  const entries=instrumentViewSources('EUNL:XETR');
  assert.equal(entries.length,2);
  assert.equal(new URL(entries[0].url).searchParams.get('mic'),'XETR');
  assert.ok(entries[1].url.endsWith('IE00B4L5Y983'));
  for(const ticker of ['URTH','BTC-USD',null,'https://different.example/EUNL:XETR'])
    assert.deepEqual(instrumentViewSources(ticker),[]);
});
