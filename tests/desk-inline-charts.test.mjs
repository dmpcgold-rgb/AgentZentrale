import assert from 'node:assert/strict';
import test from 'node:test';
import {CHART_BASE,europeChartFor,chartNavigationAllowed,inlineChartHtml} from '../src/core/desk-inline-charts.js';
test('uses the exact venue, with no silent ADR or ticker fallback',()=>{
  assert.equal(europeChartFor({symbol:'EUNL:XETR'}).symbol,'XETR:EUNL');
  assert.match(europeChartFor({symbol:'EUNL:XETR'}).timing,/Tagesenddaten/);
  assert.equal(europeChartFor({ticker:'NESN',exchange:'SIX Swiss Exchange',region:'europe'}).symbol,'SIX:NESN');
  assert.equal(europeChartFor({ticker:'VOD',exchange:'London Stock Exchange',region:'europe'}),null);
  assert.equal(europeChartFor({ticker:'SAP',exchange:'Xetra',region:'usa'}),null);
  assert.equal(europeChartFor({ticker:'<img>',exchange:'Xetra',region:'europe'}),null);
  assert.equal(europeChartFor({ticker:'X',exchange:'constructor',region:'europe'}),null);
});
test('never permits external navigation, file reads or arbitrary symbols',()=>{
  assert.ok(chartNavigationAllowed(CHART_BASE));
  assert.ok(chartNavigationAllowed('https://s.tradingview.com/embed-widget/advanced-chart/?x=1'));
  for (const url of ['https://example.com','file:///tmp/no','https://s.tradingview.com.fake.example/embed-widget/advanced-chart/',
    'https://de.tradingview.com/symbols/XETR-EUNL/','http://s.tradingview.com/embed-widget/','javascript:alert(1)'])
    assert.equal(chartNavigationAllowed(url),false,url);
  assert.throws(()=>inlineChartHtml('XETR:</script>'));
  const html=inlineChartHtml('XETR:EUNL',{dark:true});
  assert.match(html,/embed-widget-advanced-chart\.js/);
  assert.match(html,/"symbol":"XETR:EUNL"/);
  assert.match(html,/"allow_symbol_change":false/);
  assert.match(html,/"theme":"dark"/);
  assert.match(html,/TradingView/);
  assert.match(html,/default-src 'none'/);
});
