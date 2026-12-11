import {test} from 'node:test';
import assert from 'node:assert/strict';
import {csvLinks,parseViennaStocks,parseViennaEtfs} from '../vienna-watchlist.mjs';
test('only actual official CSV dates and approved link origin',()=>{
  const make=(date,link)=>'<tr><td>'+date+'</td><td><a href="'+link+'">Tagesstatistik</a></td><td>248 KB</td><td>CSV</td></tr>';
  const good='/marktdaten/statistiken/tagesstatistiken/tagesstatistik-download/?c17795%5Bfile%5D=abcde12345';
  const x=csvLinks(make('10.12.2026',good)+make('12.12.2026',good)+make('11.12.2026','https://outside.test'+good),'2026-12-11');
  assert.equal(x.length,1);assert.equal(x[0].day,'2026-12-10');
  assert.equal(new URL(x[0].url).hostname,'www.wienerborse.at');
});
test('equity file drops stale prices and duplicates, but prioritizes pinned shares',()=>{
  const header='Datum\tTitel\tISIN\tMarktsegment\tPreis zuletzt\tDatum von Preis zuletzt\tÄnderung zu Vortag\tGeldumsatz\n';
  const row=(name,isin,asof,turn='2000')=>['20261210',name,isin,'Global Market','1.200,50',asof,'-1,5',turn].join('\t');
  const r=parseViennaStocks(header+[row('ABC','US0000000001','20261210','3000'),
    row('NVDA','US67066G1040','20261210'),row('NVDA repeated','US67066G1040','20261210','1'),
    row('Stale','US0000000002','20261209')].join('\n'),'2026-12-10');
  assert.deepEqual(r.map(x=>x.name),['NVDA','ABC']);
  assert.equal(r[0].last,1200.5);assert.equal(r[0].change,-1.5);
});
test('ETF overview accepts verified matching identifiers, non-future time and no ETNs',()=>{
  const row=(name,isin,shown,date)=>'<tr><td><a data-isin="'+isin+'">'+name+'</a></td><td>99,20</td>'+
    '<td>-2,0&nbsp;% -2,5</td><td>'+date+'<br>10:23:00</td><td>'+shown+'</td><td>-</td><td>-</td><td>500</td></tr>';
  const text='<table class="overview-table"><th data-sort="price"></th><th data-sort="datetime"></th><th data-sort="isin"></th>'+
    row('Example ETF','US0000000001','US0000000001','11.12.2026')+
    row('Example ETN','US0000000002','US0000000002','11.12.2026')+
    row('Mismatch ETF','US0000000003','US0000000004','11.12.2026')+
    row('Future ETF','US0000000005','US0000000005','12.12.2026')+'</table>';
  const r=parseViennaEtfs(text,'2026-12-11');assert.equal(r.length,1);
  assert.equal(r[0].change,-2);assert.equal(r[0].last,99.2);assert.equal(r[0].time,'10:23:00');
});
