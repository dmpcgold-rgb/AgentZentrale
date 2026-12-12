// Curated external pages, never a server feed or a source for analysis.
// URLs are fixed so an instrument or server response cannot redirect the app.
export const MARKET_VIEW_SOURCES=Object.freeze([
  ['Wiener Börse','ATX live auf der Börsenseite; Aktienkurse können verzögert sein.','https://www.wienerborse.at/index/atx-AT0000999982/'],
  ['finanzen.at / finanzen.net','ATX- und DAX-Indikationen. Eine Indikation ist kein offizieller Börsenkurs.','https://www.finanzen.at/index/realtimekurs/atx'],
  ['onvista','Indexübersicht; Echtzeit hängt von Handelsplatz und Konto ab.','https://www.onvista.de/index/finder?idContinent=EU'],
  ['TradingView','Interaktive Charts; die Aktualität hängt vom Handelsplatz ab.','https://de.tradingview.com/markets/'],
  ['boerse.de','Kostenlose Kursansichten; Zeitstempel und Handelsplatz stehen auf der Seite.','https://www.boerse.de/realtime/indizes'],
].map(([label,detail,url])=>Object.freeze({label,detail,url})));

const EUNL_VIEW_SOURCES=Object.freeze([
  Object.freeze({label:'EUNL · Xetra',url:'https://live.deutsche-boerse.com/etf/ishares-core-msci-world-ucits-etf?mic=XETR'}),
  Object.freeze({label:'EUNL · Kursvergleich',url:'https://www.boerse.de/boersenkurse/iShares-Core-MSCI-World-UCITS-ETF-USD-Acc/IE00B4L5Y983'}),
]);
const EMPTY=Object.freeze([]);
export const instrumentViewSources=symbol=>symbol==='EUNL:XETR'?EUNL_VIEW_SOURCES:EMPTY;
