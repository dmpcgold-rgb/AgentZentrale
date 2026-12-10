import test from 'node:test';
import assert from 'node:assert/strict';
import { MARKET_FEEDS, NEWS_FEEDS, parseAtx, parseFx, parseNews, parseSeries, computeMarket, collectMarkets, marketSignals, newsLink, selectNews } from '../src/core/market.js';
import { routeConversation, remoteHistory } from '../src/core/conversation.js';

const byId=id=>MARKET_FEEDS.find(f=>f.id===id);
const feed=id=>NEWS_FEEDS.find(f=>f.id===id);
const now=new Date('2026-12-10T18:00:00Z');
const rows=Array.from({length:34},(_,i)=>[new Date(Date.UTC(2026,10,1+i)).toISOString().slice(0,10),100+i]);
const CLOSE='observation_date,SP500\n2026-12-04,95\n2026-12-07,\n2026-12-08,100\n2026-12-09,104\n2026-12-10,200\n';
const RSS='<rss><channel><item><title>A &amp; B: ein Test</title><link>https://www.tagesschau.de/ausland/test-100.html?x=3</link><pubDate>Thu, 10 Dec 2026 15:10:00 GMT</pubDate></item></channel></rss>';

test('market and news intent are local even when a model connection exists',()=>{
  assert.equal(routeConversation('Zeig mir den Marktüberblick',true).action,'market');
  assert.equal(routeConversation('Weltnachrichten',false).view,'news');
  assert.equal(routeConversation('Kaufe Aktien',true).action,'hint');
  assert.deepEqual(remoteHistory([{scope:'local',role:'assistant',content:'Kurse'},{scope:'remote',role:'user',content:'Test'}]),[{role:'user',content:'Test'}]);
});
test('date gaps, duplicate observations, future and partial closing values never inflate returns',()=>{
  const parsed=parseSeries(CLOSE,'SP500');
  const q=computeMarket(byId('SP500'),[...parsed,['2026-12-09',104],['2026-12-11',800]],now);
  assert.equal(q.asOf,'2026-12-09');
  assert.ok(Math.abs(q.day1-4)<1e-8);
  assert.equal(q.day5,null);
  assert.equal(q.day20,null);
  assert.equal(q.trend,null);
  assert.equal(computeMarket(byId('SP500'),rows,now).trend,'Aufwärts');
  assert.equal(computeMarket(byId('SP500'),rows.map(([d,v])=>[d,200-v]),now).trend,'Abwärts');
});
test('ATX comma decimal close, ECB dollar quote, and Treasury change measured in basis points',()=>{
  const atx=parseAtx('\uFEFFDatum;Eröffnungspreis;Tageshoch;Tagestief;Schlusspreis;Diff.%;\n"10.12.2026";"6162,43";"6200,00";"6130,13";"6.182,43";"0,02 %";');
  assert.deepEqual(atx,[['2026-12-10',6182.43]]);
  assert.equal(computeMarket(byId('ATX'),atx,new Date('2026-12-10T15:00:00Z')),null);
  const data=`<gesmes:Envelope><Cube><Cube time="2026-12-10"><Cube currency="USD" rate="1.0855"/><Cube currency="JPY" rate="169.3"/></Cube></Cube></gesmes:Envelope>`;
  assert.deepEqual(parseFx(data),[['2026-12-10',1.0855]]);
  assert.ok(Math.abs(computeMarket(byId('DGS10'),[['2026-12-08',4.90],['2026-12-09',5.05]],now).day1-15)<1e-8);
});
test('public news is deduplicated and bounded to HTTPS belonging to the feed',()=>{
  const f=feed('ard-world');
  const [article]=parseNews(RSS,f,now);
  assert.equal(article.title,'A & B: ein Test');
  assert.equal(article.link,'https://www.tagesschau.de/ausland/test-100.html');
  for(const link of ['javascript:alert(1)','http://www.tagesschau.de/a','https://tagesschau.de.evil.test/a','https://tagesschau.de@evil.test/a','https://bad@tagesschau.de/a','https://tagesschau.de:123/a'])
    assert.equal(newsLink(link,f),null);
  assert.deepEqual(parseNews(RSS.replace('10 Dec','01 Dec'),f,now),[]);
  assert.deepEqual(parseNews(RSS.replace('15:10:00','23:10:00'),f,now),[]);
  assert.equal(selectNews([article,article,{...article,date:'2026-12-09T15:00:00.000Z'}]).length,1);
});
test('public refresh has no account inputs and distinguishes failed feeds from old cached figures',async()=>{
  const seen=[];
  const data=await collectMarkets({now,fetcher:async(url,opts)=>{
    seen.push(url);
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.method,'GET');
    assert.equal(opts.headers.Authorization,undefined);
    let response=url.includes('id=SP500')?CLOSE:url.includes('ausland')?RSS:null;
    return {ok:response!==null,text:async()=>response};
  },previous:{rows:[{id:'ATX',asOf:'2026-12-08',last:6250}]}});
  assert.equal(seen.length,MARKET_FEEDS.length+NEWS_FEEDS.length+5);
  assert.ok(seen.filter(url=>url.includes("&cosd=")).every(url=>url.startsWith("https://fred.stlouisfed.org/")));
  assert.ok(data.unavailable.includes('ATX'));
  assert.ok(!data.unavailable.includes('SP500'));
  assert.deepEqual(data.rows.map(q=>q.id),['SP500','ATX']);
  assert.equal(data.news[0].feed,'ard-world');
});
test('extreme movement and official monetary decisions only; outage and stale data do not alert',()=>{
  const day='2026-12-09';
  const world=parseNews(RSS,feed('ard-world'),now)[0];
  const r={unavailable:['NIKKEI225'],rows:[
    {id:'SP500',asOf:day,day1:-2.7},
    {id:'NIKKEI225',asOf:day,day1:6},
    {id:'VIXCLS',asOf:day,day1:30,last:21.5,previous:16.5},
    {id:'DCOILBRENTEU',asOf:'2026-12-08',day1:7},
  ],news:[world,{feed:'fed',title:'Federal Reserve issues FOMC statement',date:'2026-12-10T17:00:00.000Z'}]};
  assert.deepEqual(marketSignals(r,now).map(x=>x.key),['SP500:2026-12-09','VIXCLS:2026-12-09','fed:2026-12-10']);
});
