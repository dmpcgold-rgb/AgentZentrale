// Official chart embed only. Never fetch, parse, store or use its prices as a Desk feed.
export const CHART_BASE='https://app.agentzentrale.invalid/';
const EMBED_SCRIPT='https://s.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
const FRAMES=['s.tradingview.com','www.tradingview-widget.com','widgets.tradingview-widget.com','www.tradingview.com','de.tradingview.com'];
export const EUROPE_BENCHMARKS=Object.freeze([
  Object.freeze({symbol:'XETR:EUNL',title:'MSCI World · EUNL',timing:'Tagesenddaten oder letzter verfügbarer Stand'}),
  Object.freeze({symbol:'VIE:ATX',title:'ATX',timing:'Verzögerte Daten oder letzter verfügbarer Stand'}),
  Object.freeze({symbol:'XETR:DAX',title:'DAX',timing:'Tagesenddaten oder letzter verfügbarer Stand'}),
]);
const venues=Object.freeze({
  'Xetra':['XETR','Tagesenddaten oder letzter verfügbarer Stand'],
  'SIX Swiss Exchange':['SIX','Tagesenddaten oder letzter verfügbarer Stand'],
  'Bolsa De Madrid':['BME','Verzögerte Daten oder letzter verfügbarer Stand'],
  'Borsa Italiana':['MIL','Tagesenddaten oder letzter verfügbarer Stand'],
  'Wiener Boerse Ag':['VIE','Verzögerte Daten oder letzter verfügbarer Stand'],
});
const allowedSymbol=/^(XETR|VIE|SIX|BME|MIL):[A-Z0-9][A-Z0-9.-]{0,14}$/;
export function europeChartFor(item){
  if(item?.symbol==='EUNL:XETR')return EUROPE_BENCHMARKS[0];
  if(item?.region!=='europe'||!Object.hasOwn(venues,item.exchange)||
      typeof item.ticker!=='string'||!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(item.ticker))return null;
  const [exchange,timing]=venues[item.exchange];
  return {symbol:exchange+':'+item.ticker,title:item.ticker+' · '+exchange,timing};
}
export function chartNavigationAllowed(url){
  if(url===CHART_BASE||url==='about:blank')return true;
  try{
    const p=new URL(url);
    return p.protocol==='https:'&&!p.username&&!p.password&&!p.port&&FRAMES.includes(p.hostname)&&
      /^\/(?:embed-widget|widgetembed)(?:\/|$)/.test(p.pathname);
  }catch{return false;}
}
export function inlineChartHtml(symbol,{dark=false}={}){
  if(typeof symbol!=='string'||!allowedSymbol.test(symbol))throw new Error('Chart-Symbol nicht unterstützt.');
  const bg=dark?'#101322':'#fff',ink=dark?'#BFCBE1':'#525D73';
  const cfg={autosize:true,symbol,interval:'D',timezone:'Europe/Vienna',theme:dark?'dark':'light',backgroundColor:bg,
    style:'1',locale:'de',withdateranges:true,hide_side_toolbar:true,allow_symbol_change:false,
    save_image:false,calendar:false,support_host:'https://www.tradingview.com'};
  return `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src https://s3.tradingview.com; frame-src ${FRAMES.map(h=>'https://'+h).join(' ')}; style-src 'unsafe-inline';">
<title>Kurschart in AgentZentrale</title><style>
html,body{height:100%;margin:0;background:${bg};color:${ink};font:12px system-ui}
.tradingview-widget-container{height:100%;width:100%}
.tradingview-widget-container__widget{height:calc(100% - 24px);width:100%}
.tradingview-widget-copyright{text-align:center;height:24px;line-height:24px}
a{color:${ink}}
</style></head><body><div class="tradingview-widget-container">
<div class="tradingview-widget-container__widget"></div>
<div class="tradingview-widget-copyright"><a href="https://www.tradingview.com/symbols/${symbol.replace(':','-')}/" target="_blank" rel="noopener nofollow"><span class="blue-text">${symbol} Chart</span></a><span class="trademark"> von TradingView</span></div>
<script src="${EMBED_SCRIPT}" type="text/javascript" async>${JSON.stringify(cfg)}</script>
</div></body></html>`;
}
