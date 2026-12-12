import React,{useEffect,useMemo,useRef,useState} from 'react';
import {AccessibilityInfo,Alert,Animated,AppState,KeyboardAvoidingView,Linking,Modal,Platform,Pressable,ScrollView,StyleSheet,Switch,Text,TextInput,View,useColorScheme,useWindowDimensions} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {SafeAreaProvider,SafeAreaView} from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {DESK_CONNECTION_STATES,deskRequestId} from '../api/desk-v2.js';
import {useTradingDeskServer} from '../store/deskV2Store.js';
import {AGENT_STYLE,PAGES,deskMessages,eventText,messengerRows,ledgerNumber,metric,normalizeAgentEdit,normalizedPortfolio,plain,seqArray,stamp,statusText,validCandles,validNum} from '../core/desk-v2-model.js';
import {deskLight,priceLine} from '../core/trading-desk-board.js';
import WebView from 'react-native-webview';
import {CHART_BASE,EUROPE_BENCHMARKS,chartNavigationAllowed,europeChartFor,inlineChartHtml} from '../core/desk-inline-charts.js';

const dark={bg:'#1A2033',tile:'#252D45',paper:'#101322',ink:'#F4F5FF',muted:'#BFCBE1',line:'#3B4966',purple:'#CDADFF',
  green:'#63D9A5',red:'#FF909E',yellow:'#F4D783'};
const light={bg:'#F4F3FA',tile:'#FFFFFF',paper:'#ECECF5',ink:'#22253A',muted:'#525D73',line:'#CACDE0',purple:'#554184',
  green:'#136B49',red:'#AB343F',yellow:'#725023'};
const appearanceKey='agentzentrale.desk.v2.appearance';
const roleDesign={
  scanner:{color:'#78B9FF',icon:'scan-outline',detail:'Findet auffällige Kursbewegungen.'},
  news:{color:'#FFD27B',icon:'newspaper-outline',detail:'Prüft Meldungen und ihre Quellen.'},
  trader:{color:'#77E4C1',icon:'trending-up-outline',detail:'Bewertet mögliche Einstiege.'},
  skeptic:{color:'#CEAFFF',icon:'search-outline',detail:'Sucht nach Lücken und Gegenargumenten.'},
  risk:{color:'#BBD1EE',icon:'shield-checkmark-outline',detail:'Behält Positionsgröße und Risikolimits im Blick.'},
  exit:{color:'#FF9BAE',icon:'exit-outline',detail:'Prüft mögliche Ausstiege.'},
};
const navDesign={desk:['desktop-outline','#80E8CD'],dashboard:['stats-chart-outline','#A8CCFF'],agents:['people-outline','#D7BBFF'],
  chat:['chatbubbles-outline','#80E8CD'],portfolio:['wallet-outline','#FFC797'],history:['time-outline','#A8CCFF'],
  settings:['options-outline','#D0C9EE']};
const roleTint=id=>roleDesign[id]?.color??'#CCB9EF';
const skyline=[24,39,20,42,30,23,45,29,25,36,23,31,37,29,41,20];
const signed=(n,d=2)=>validNum(n)?(n>0?'+':'')+metric(n,d):'—';
const money=(n,c='')=>validNum(n)?signed(n)+(c?' '+c:''):'—';
const percent=n=>validNum(n)?metric(n*100)+' %':'—';
const markets={crypto:'Krypto',stock:'Aktien',etf:'ETFs'};
const regionNames={usa:'USA',europe:'Europa',asia:'Asien'};
const feedLabel=q=>({live_single_venue:'Live-Kurs · nur '+(q?.venue??q?.source??'dieser Handelsplatz'),
  market_closed:'Börse geschlossen · letzter verfügbarer Kurs',
  historic:'Letzter historischer Kurs',stale:'Kurs nicht aktuell'}[q?.price_status]??'');
const quoteFallback=item=>item?.available===false?'Kein Kursfeed für diesen Titel verbunden.':'Noch kein bestätigter Kurs verfügbar.';

function useMarketSelection(s){
  const [type,setType]=useState('crypto'),[region,setRegion]=useState('usa'),[query,setQuery]=useState('');
  const [symbol,setSymbol]=useState(''),[page,setPage]=useState(0);
  const catalog=useMemo(()=>supported(s),[s.instruments,s.supported_symbols]);
  const inCategory=catalog.filter(i=>i.asset_class===type&&
    (type!=='stock'||!s.regional_universe||Number.isInteger(i.rank)));
  const hasRegions=inCategory.some(i=>i.region in regionNames);
  const term=query.trim().toLocaleLowerCase('de');
  const filtered=inCategory.filter(i=>(!hasRegions||i.region===region||(!i.region&&region==='usa'))&&
    (!term||[i.symbol,i.ticker,i.name,i.label].some(x=>typeof x==='string'&&x.toLocaleLowerCase('de').includes(term))));
  const maxPage=Math.max(0,Math.ceil(filtered.length/12)-1), currentPage=Math.min(page,maxPage);
  const displayed=filtered.slice(currentPage*12,(currentPage+1)*12);
  return {type,region,query,catalog,hasRegions,filtered,displayed,currentPage,maxPage,universe:s.regional_universe,
    selection:displayed.find(i=>i.symbol===symbol)??displayed[0],
    setType:t=>{setType(t);setQuery('');setPage(0);setSymbol('');},
    setRegion:r=>{setRegion(r);setQuery('');setPage(0);setSymbol('');},
    setQuery:q=>{setQuery(q);setPage(0);setSymbol('');},setSymbol,setPage};
}

function MarketSelector({colors,market:m}){
  return <>
    <View style={st.tabs}>{Object.entries(markets).filter(([id])=>m.catalog.some(i=>i.asset_class===id)).map(([id,label])=>
      <Btn key={id} {...{colors,label}} selected={m.type===id} onPress={()=>m.setType(id)}/>)}</View>
    {m.hasRegions?<View style={st.tabs}>{Object.entries(regionNames).map(([id,label])=>
      <Btn key={id} {...{colors,label}} selected={m.region===id} onPress={()=>m.setRegion(id)}/>)}</View>:null}
    {m.hasRegions&&m.universe?<Txt colors={colors} muted>ACWI-Auswahl nach Fondsgewicht · Stand {m.universe.as_of}</Txt>:null}
    {m.hasRegions?<TextInput value={m.query} onChangeText={m.setQuery} placeholder="Aktienname oder Kürzel suchen"
      placeholderTextColor={colors.muted} accessibilityLabel="Aktien suchen" autoCorrect={false}
      style={{borderRadius:12,borderWidth:1,borderColor:colors.line,color:colors.ink,paddingHorizontal:12,paddingVertical:9}}/>:null}
    {m.displayed.length?<View style={st.tabs}>{m.displayed.map(item=><Btn key={item.symbol} {...{colors}}
      label={item.ticker??item.symbol} selected={m.selection?.symbol===item.symbol} onPress={()=>m.setSymbol(item.symbol)}/>)}</View>:
      <Txt colors={colors} muted>Keine Titel gefunden.</Txt>}
    {m.maxPage>0?<View style={st.tabs}>
      <Btn {...{colors}} label="Zurück" disabled={m.currentPage===0} onPress={()=>m.setPage(m.currentPage-1)}/>
      <Txt colors={colors} muted>{m.currentPage+1}/{m.maxPage+1} · {m.filtered.length} Titel</Txt>
      <Btn {...{colors}} label="Weiter" disabled={m.currentPage===m.maxPage} onPress={()=>m.setPage(m.currentPage+1)}/>
    </View>:null}
  </>;
}

function useDisplayedTick(readTick,selected,enabled){
  const [result,setResult]=useState(null);
  useEffect(()=>{
    if(!readTick||!selected||!enabled)return;
    let active=true,foreground=!['background','inactive'].includes(AppState.currentState),timer,inFlight=false;
    const run=async()=>{
      if(!active||!foreground||inFlight)return;
      inFlight=true;
      let delay=10000;
      try{
        const q=await readTick(selected);
        if(!active||!foreground)return;
        if(q?.symbol!==selected||q.verified!==true||!validNum(q.price)||q.price<=0||
           !Number.isFinite(Date.parse(q.as_of)))throw new Error('Unbestätigter Kurs');
        setResult({symbol:selected,readTick,q});
        delay=q.market_open===false?30000:5000;
      }catch{if(active&&foreground)setResult({symbol:selected,readTick,q:null});}
      finally{inFlight=false;if(active&&foreground)timer=setTimeout(run,delay);}
    };
    void run();
    const sub=AppState.addEventListener('change',next=>{
      foreground=next==='active';
      clearTimeout(timer);
      if(foreground)void run();else setResult(null);
    });
    return ()=>{active=false;clearTimeout(timer);sub.remove();};
  },[readTick,selected,enabled]);
  return enabled&&result?.symbol===selected&&result.readTick===readTick?result.q:null;
}

function MarketPrice({colors,selection,tick,saved}){
  if(!selection)return null;
  const q=tick??saved;
  return <>
    <Txt colors={colors} bold>{selection.name??selection.label??selection.symbol}{selection.exchange?' · '+selection.exchange:''}{q?' · '+metric(q.price)+' '+q.currency:''}</Txt>
    {q?<Txt colors={colors} muted>{(tick?feedLabel(q):'Letzter gespeicherter Kurs')+' · '+plain(q.source,'Quelle nicht angegeben')+' · '+stamp(q.as_of)+' (Wien)'}</Txt>:
      <Txt colors={colors} muted>{quoteFallback(selection)}</Txt>}
  </>;
}
const supported=s=>{
  const list=seqArray(s.instruments).filter(i=>typeof i?.symbol==='string'&&i.symbol.length<=32);
  return list.length?list:seqArray(s.supported_symbols).filter(sym=>typeof sym==='string').map(symbol=>({symbol,asset_class:'crypto',available:true}));
};
const roleOf=(id,agents)=>agents.find(a=>a?.id===id)??{id,name:id==='user'?'Du':AGENT_STYLE[id]?.name??'Desk'};
const colorOf=agent=>AGENT_STYLE[agent?.id]?.color??'#6A668A';
const runStatus=a=>/^(running|analyzing|working|analysiert)$/i.test(String(a?.status));
const agentStatusLabel=a=>a?.status==='ready'?'Bereit · beobachtet':
  a?.status==='queued'?'Auftrag wartet':
  a?.status==='offline'?'Dienst nicht erreichbar':
  a?.status==='analyzing'&&a.activity_symbol?'Analysiert '+a.activity_symbol:
  statusText(a?.status);

const openSource=url=>{
  try{const u=new URL(url);if(u.protocol==='https:'&&!u.username&&!u.password)void Linking.openURL(u.href).catch(()=>{});}catch{}
};
const finiteCurve=rows=>seqArray(rows).map(row=>typeof row==='number'?row:row?.equity).filter(n=>validNum(n)&&n>0);
export default function DeskV2Panel({legacy}){
  const desk=useTradingDeskServer();
  const systemScheme=useColorScheme();
  const {width,fontScale}=useWindowDimensions();
  const columns=width>=360&&fontScale<1.15?4:width>=320&&fontScale<1.3?3:2;
  const [appearance,setAppearance]=useState('system');
  const colors=((appearance==='system'?systemScheme:appearance)==='light')?light:dark;
  useEffect(()=>{
    let mounted=true;
    AsyncStorage.getItem(appearanceKey).then(value=>{if(mounted&&['system','dark','light'].includes(value))setAppearance(value);}).catch(()=>{});
    return ()=>{mounted=false;};
  },[]);
  const persistAppearance=value=>{
    setAppearance(value);void AsyncStorage.setItem(appearanceKey,value).catch(()=>{});
  };
  const [page,setPage]=useState('desk'),[showLegacy,setShowLegacy]=useState(false),[selected,setSelected]=useState(null);
  const [chartPreview,setChartPreview]=useState(false);
  const [target,setTarget]=useState('all'),[url,setUrl]=useState(''),[token,setToken]=useState('');
  useEffect(()=>{setUrl(desk.url);},[desk.url]);
  const s=desk.snapshot,agents=seqArray(s?.agents).filter(a=>a?.id&&a.name);
  const networkOkay=['live','polling'].includes(desk.connection),actionOkay=networkOkay&&s?.health?.db===true&&!desk.busy;
  const chatOkay=actionOkay&&s?.health?.queue===true&&s?.health?.worker!==false;
  const queueOkay=chatOkay&&s.running===true;
  const notify=(title,message,action)=>Alert.alert(title,message,[{text:'Abbrechen',style:'cancel'},{text:'Bestätigen',onPress:action}]);
  function focusAgent(agent){setSelected(agent.id);setPage('agents');}
  function messageAgent(id){setTarget(id);setPage('chat');}
  const actions={colors,notify};
  return <View style={st.stack}>
    <Panel title="AI Trading Desk" colors={colors}>
      <View style={st.connectionRow}><View accessible={false} style={[st.statusDot,{backgroundColor:networkOkay?colors.green:colors.yellow}]}/>
        <Txt colors={colors} bold>{desk.loading?'Verbindung wird geladen …':!desk.connected?'Trading-Desk-Server nicht eingerichtet':DESK_CONNECTION_STATES[desk.connection]}</Txt></View>
      <Txt colors={colors} muted>{s?('Modus: '+(s.mode==='observe'?'Beobachtung':'Paper Trading')+' · '+(s.running?'Serverbetrieb aktiv':'Serverbetrieb pausiert')):'Vorgesehen: Paper Trading · kein Echtgeldmodus'}</Txt>
      {s?.updated_at?<Txt colors={colors} muted>Serverstand: {stamp(s.updated_at)} (Wien){!networkOkay?' · gespeichert / nicht aktuell':''}</Txt>:null}
      {networkOkay&&s?.running&&s.health?.worker===false?<Txt colors={colors} color={colors.red}>Auftragsdienst nicht erreichbar. Kurse und Aufträge werden getrennt geprüft.</Txt>:null}
      {networkOkay&&s?.work?.schedule_blocked?<Txt colors={colors} color={colors.yellow}>Zu viele offene Aufträge. Der Server arbeitet zuerst die Warteschlange ab.</Txt>:null}
      {desk.error?<Txt accessibilityLiveRegion="polite" colors={colors} color={colors.red}>{desk.error}</Txt>:null}
    </Panel>
    {!desk.connected&&!desk.loading?<Panel title="Verbindung einrichten" colors={colors}>
      <Txt colors={colors} muted>Nur die private HTTPS-Adresse und den Desk-Zugriffsschlüssel verwenden. Keine KI-, Broker- oder Datenanbieter-Schlüssel eingeben.</Txt>
      <ConnectionFields {...{url,token,setUrl,setToken,desk,colors}}/>
      <Btn {...{colors}} label={chartPreview?'Europa-Charts schließen':'Europa-Charts öffnen'} onPress={()=>setChartPreview(p=>!p)}/>
      {chartPreview?<EuropeCharts {...{colors}}/>:null}
      {legacy?<Btn {...{colors}} label="Bisherige Marktübersicht öffnen" onPress={()=>setShowLegacy(!showLegacy)}/>:null}
      {showLegacy&&legacy?legacy:null}
    </Panel>:null}
    {desk.connected?<>
      <View style={st.deskNav} accessibilityRole="tablist">{Object.entries(PAGES).map(([id,label])=>{
        const active=page===id,[icon,tint]=navDesign[id];
        return <Pressable key={id} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{selected:active}}
          onPress={()=>setPage(id)} style={({pressed})=>[st.deskTab,{flexBasis:columns===4?'23%':columns===3?'31%':'47%',
            backgroundColor:colors.tile,borderColor:active?(colors===dark?tint:colors.purple):colors.line,opacity:pressed ? .75 : 1}]}>
          <Ionicons name={icon} size={19} color={colors===dark?tint:colors.purple}/>
          <Txt colors={colors} bold style={st.deskTabLabel}>{label}</Txt>
        </Pressable>;
      })}</View>
      {!s&&page!=='settings'?<Panel title="Noch keine bestätigten Daten" colors={colors}>
        <Txt colors={colors} muted>Keine Kurse, Kontowerte oder Agentenmeldungen werden ohne Server erzeugt.</Txt>
        <Btn {...{colors}} label="Erneut verbinden" disabled={desk.busy} onPress={()=>void desk.refresh()}/>
      </Panel>:null}
      {s&&page==='desk'?<DeskRoom {...{...actions,desk,s,agents,queueOkay,focusAgent,networkOkay}}/>:null}
      {s&&page==='dashboard'?<Dashboard {...{colors,s,desk,networkOkay}}/>:null}
      {s&&page==='agents'?<Roles {...{...actions,desk,s,agents,selected,setSelected,actionOkay,messageAgent}}/>:null}
      {s?<Chat {...{colors,desk,agents,target,setTarget,queueOkay:chatOkay}} visible={page==='chat'} onClose={()=>setPage('desk')}/>:null}
      {s&&page==='portfolio'?<Portfolio {...{colors,s}}/>:null}
      {s&&page==='history'?<History {...{colors,desk,agents,s}}/>:null}
      {page==='settings'?<Panel title="Desk-Einstellungen" colors={colors}>
        <Txt colors={colors} muted>Beobachtung und virtuelles Paper Trading. Echtgeld-Orders sind in diesem Build nicht möglich.</Txt>
        {s?<><View style={st.tabs}>{[['paper','Paper Trading'],['observe','Beobachtung']].map(([mode,label])=><Btn
          key={mode} {...{colors}} label={label} selected={s.mode===mode} disabled={!actionOkay||s.mode===mode}
          onPress={()=>notify('Modus wechseln?',label+' wird am Server gespeichert.',()=>void desk.command('switchMode',mode))}/>)}</View>
          <Btn {...{colors}} label={s.running?'Serverbetrieb stoppen':'Serverbetrieb starten'} disabled={!actionOkay}
            onPress={()=>notify(s.running?'Desk stoppen?':'Desk starten?',s.running?
              'Der globale Stopp wird serverseitig gesetzt. Bereits gespeicherte Daten bleiben erhalten.':
              'Der Desk arbeitet anschließend unabhängig von dieser App. Vorhandene Serverbudgets bleiben wirksam.',
              ()=>void desk.command('setRunning',!s.running))}/>
          <CostView {...{colors,s}}/>
        </>:null}
        <DeskPushSettings {...{desk,colors,networkOkay,notify}}/>
        <Txt colors={colors} bold>Desk-Design</Txt>
        <View style={st.tabs}>{[['system','System'],['dark','Dunkel'],['light','Hell']].map(([value,label])=><Btn
          key={value} {...{colors}} label={label} selected={appearance===value} onPress={()=>persistAppearance(value)}/>)}</View>
        <Txt colors={colors} bold>Verbindung wechseln</Txt>
        <ConnectionFields {...{url,token,setUrl,setToken,desk,colors}}/>
        <Btn {...{colors}} label="Desk-Verbindung entfernen" disabled={desk.busy} onPress={()=>notify(
          'Desk-Verbindung entfernen?','Nur der Zugriffsschlüssel auf diesem Gerät wird entfernt. Der Server wird nicht gestoppt.',
          ()=>void desk.disconnect())}/>
      </Panel>:null}
    </>:null}
  </View>;
}
function DeskPushSettings({desk,colors,networkOkay,notify}){
  const disabled=desk.pushBusy||desk.busy||!networkOkay;
  return <View style={st.stack}>
    <Txt colors={colors} bold>Server-Push auf diesem Android-Gerät</Txt>
    <Txt colors={colors} muted>{desk.push?.enabled?'Zuletzt vom Server bestätigt. ':
      desk.push?'Anmeldung nicht bestätigt. ':'Nicht angemeldet. '}
      Meldungen können auch bei geschlossener App über Android eintreffen.</Txt>
    {!desk.pushConfigured?<Txt colors={colors} muted>Diese APK wurde ohne Firebase-Konfiguration gebaut. Echte Desk-Pushs sind darin nicht verfügbar.</Txt>:null}
    {desk.pushNotice?<Txt colors={colors} accessibilityLiveRegion="polite">{desk.pushNotice}</Txt>:null}
    {desk.pushConfigured&&!desk.push?.enabled?<Btn {...{colors}} label="Android-Server-Push aktivieren" disabled={disabled}
      onPress={()=>notify('Server-Push erlauben?','Nur der Android-Gerätetoken wird auf dem eigenen Desk-Server gespeichert. Android kann zusätzlich um Erlaubnis bitten.',
        ()=>void desk.updatePush('enable'))}/>:null}
    {desk.push?.enabled?<Btn {...{colors}} label="Echten Test-Push senden" disabled={disabled}
      onPress={()=>void desk.updatePush('test')}/>:null}
    {desk.push?<Btn {...{colors}} label="Gerät vom Server-Push abmelden" disabled={disabled}
      onPress={()=>notify('Push auf diesem Gerät abmelden?','Der Server sendet anschließend keine Desk-Meldungen mehr an dieses Gerät.',
        ()=>void desk.updatePush('disable'))}/>:null}
    <Txt colors={colors} muted>Diese Funktion ist unabhängig von den lokalen Markt-Warnungen der App.</Txt>
  </View>;
}
function ConnectionFields({url,token,setUrl,setToken,desk,colors}){
  const connect=async()=>{if(await desk.save(url,token))setToken('');};
  return <>
    <Field {...{colors}} label="Private Desk-HTTPS-Adresse" value={url} onChangeText={setUrl}
      autoCorrect={false} autoCapitalize="none" inputMode="url"/>
    <Field {...{colors}} label="Desk-Zugriffsschlüssel" value={token} onChangeText={setToken}
      autoCorrect={false} autoCapitalize="none" secureTextEntry/>
    <Btn {...{colors}} label="Desk sicher verbinden" disabled={desk.busy||!url.trim()||!token.trim()} onPress={()=>void connect()}/>
  </>;
}
function DeskRoom({colors,desk,s,agents,queueOkay,focusAgent,networkOkay,notify}){
  const {width,fontScale}=useWindowDimensions();
  const wide=width>=370&&fontScale<=1.05;
  const pending=useRef(null);
  const market=useMarketSelection(s),listed=market.selection,selected=listed?.symbol??'';
  const saved=seqArray(s.quotes).find(q=>q?.symbol===selected);
  const tick=useDisplayedTick(desk.readTick,selected,networkOkay&&s.market_tick===true&&listed?.available!==false);
  const recent=deskMessages(desk.events);
  const daylight=deskLight(new Date().toISOString());
  const last=recent.at(-1), actor=last?roleOf(last.payload?.actor==='user'?'user':last.actor,agents):null;
  const runAnalysis=()=>{
    if(!selected||listed?.available===false)return;
    const intent=pending.current?.symbol===selected?pending.current:{symbol:selected,id:deskRequestId()};
    pending.current=intent;
    notify('Marktanalyse planen?',selected+' · Analysiert am Server. Externe Modellkosten sind nur bei deiner dort eingerichteten Konfiguration möglich. Keine Order.',
      async()=>{if(await desk.command('analyse',selected,intent.id))pending.current=null;});
  };
  return <>
    <Panel title="Handelsraum" colors={colors}>
      <View style={[st.sky,{backgroundColor:daylight==='day'?'#BEDFF2':'#242D50'}]}>
        <AnimatedSky day={daylight==='day'}/>
        <Txt colors={colors} color={daylight==='day'?'#21384D':'#EDF2FF'} bold>{networkOkay?(s.running?'DESK · AKTIV':'DESK · PAUSIERT'):'DESK · LETZTER STAND'}</Txt>
        <Txt colors={colors} color={daylight==='day'?'#21384D':'#EDF2FF'} muted>{stamp(s.updated_at)} (Wien)</Txt>
      </View>
      <View style={st.desks}>{agents.map(a=>{
        const active=runStatus(a),market=seqArray(s.quotes).find(q=>q?.symbol===selected);
        return <Pressable key={a.id} onPress={()=>focusAgent(a)} accessibilityRole="button"
          accessibilityLabel={'Agent öffnen: '+a.name} style={({pressed})=>[st.desk,{width:wide?'31.8%':'48.8%',
            backgroundColor:colors.tile,borderColor:active?(colors===dark?roleTint(a.id):colors.purple):colors.line,opacity:pressed ? .76 : 1}]}>
          <View style={[st.monitor,{borderColor:colorOf(a)}]}>
            <LineChart colors={colors} small values={validCandles(market?.candles).map(x=>x.close)}/>
          </View>
          <Robot role={a.id} animated={active}/>
          <Txt colors={colors} bold style={st.agentName}>{a.name}</Txt>
          <View style={[st.agentStatus,{backgroundColor:colors.bg}]}>
            <View accessible={false} style={[st.statusDot,{backgroundColor:active?colors.green:colors.muted}]}/>
            <Txt colors={colors} muted style={st.agentStatusText}>{agentStatusLabel(a)}</Txt>
          </View>
        </Pressable>;
      })}</View>
      {!agents.length?<Txt colors={colors} muted>Der Server hat keine Rollen gemeldet.</Txt>:null}
      {last&&actor?<View style={[st.bubble,{backgroundColor:colors.tile}]}><Txt colors={colors} color={colors===dark?roleTint(actor.id):colors.purple} bold>
        {actor.name} · {stamp(last.at)}</Txt><Txt colors={colors}>{eventText(last)}</Txt></View>:null}
      <MarketSelector {...{colors,market}}/>
      <MarketPrice {...{colors,selection:listed,tick,saved}}/>
      <Btn {...{colors}} label="Analyse am Server planen" disabled={!queueOkay||!selected||listed?.available===false} onPress={runAnalysis}/>
      {!queueOkay?<Txt colors={colors} muted>Neue Analysen brauchen einen erreichbaren, laufenden Desk mit Warteschlange.</Txt>:null}
    </Panel>
    <Decision colors={colors} decision={s.decision} agents={agents}/>
  </>;
}
function Decision({colors,decision,agents}){
  const d=decision;
  const verdict=typeof d?.verdict==='string'?d.verdict.toUpperCase():'';
  const allowed=['KAUFEN','VERKAUFEN','WARTEN','LASSEN'];
  const aliases={BUY:'KAUFEN',SELL:'VERKAUFEN',WAIT:'WARTEN',REJECT:'LASSEN',HOLD:'WARTEN'};
  const display=allowed.includes(verdict)?verdict:aliases[verdict]??'OFFEN';
  const slide=useRef(new Animated.Value(1)).current;
  const allowMotion=useReducedMotion()===false;
  useEffect(()=>{
    if(!allowMotion){slide.setValue(1);return;}
    slide.setValue(.82);
    const anim=Animated.timing(slide,{toValue:1,duration:190,useNativeDriver:true});
    anim.start();return()=>anim.stop();
  },[display,allowMotion,slide]);
  const opinions=Array.isArray(d?.opinions)?d.opinions:Object.entries(d?.opinions??{}).map(([id,value])=>
    typeof value==='string'?{id,vote:value}:{id,...value});
  return <Panel title="Desk-Entscheidung" colors={colors}>
    {!d?<Txt colors={colors} muted>Noch keine bestätigte Entscheidung.</Txt>:<>
      <Animated.View accessible accessibilityLabel={'Desk-Urteil: '+display}
        style={[st.flip,{opacity:slide,transform:[{scaleY:slide}]}]}>
        {display.split('').map((letter,i)=><Text key={i} style={st.letter}>{letter}</Text>)}
      </Animated.View>
      <Txt colors={colors} muted>{stamp(d.as_of)} (Wien) · {d.approved===true?'Risikoprüfung bestanden':'Nicht zur Ausführung freigegeben'} · keine Echtgeld-Order</Txt>
      <Txt colors={colors}>{plain(d.reason,'Der Server hat keine Begründung geschickt.')}</Txt>
      <Metrics colors={colors} items={[['Einstieg',metric(d.entry)],['Stop-Loss',metric(d.stop)],['Take-Profit',metric(d.target)],
        ['Chancen-Risiko',validNum(d.rr)?metric(d.rr)+':1':'—']]}/>
      {opinions.length?<Txt colors={colors} bold>Abstimmung · {Object.entries(opinions.reduce((bag,opinion)=>{
        const vote=plain(opinion?.vote??opinion?.verdict,'').toUpperCase();
        if(vote)bag[vote]=(bag[vote]??0)+1;
        return bag;
      },{})).map(([vote,count])=>(aliases[vote]??(vote==='PASS'?'LASSEN':vote))+': '+count).join(' · ')}</Txt>:null}
      {opinions.map((o,i)=><Txt key={i} colors={colors}>{roleOf(o?.id??o?.agent_id??o?.role,agents).name}: {aliases[o?.vote]??(o?.vote==='PASS'?'LASSEN':plain(o?.vote??o?.verdict,''))}
        {o?.text||o?.reason||o?.summary?' · '+plain(o.text??o.reason??o.summary):''}</Txt>)}
      {seqArray(d.uncertainties).map((text,i)=><Txt key={i} colors={colors} muted>{plain(text)}</Txt>)}
      {seqArray(d.sources).map((item,i)=>{
        const url=typeof item==='string'?item:item?.url;
        return typeof url==='string'?<Btn key={i} {...{colors}} label={plain(item?.name,'Entscheidungsquelle '+(i+1))}
          role="link" onPress={()=>openSource(url)}/>:null;
      })}
    </>}
  </Panel>;
}
function InlineMarketChart({colors,item}){
  const [problem,setProblem]=useState(false);
  const [attempt,setAttempt]=useState(0);
  const darkMode=colors===dark;
  const src=useMemo(()=>({html:inlineChartHtml(item.symbol,{dark:darkMode}),baseUrl:CHART_BASE}),[item.symbol,darkMode]);
  useEffect(()=>{setProblem(false);},[item.symbol]);
  return <>
    <Txt colors={colors} bold>{item.title} · TradingView</Txt>
    <Txt colors={colors} muted>{item.timing}. Nur Anzeige, keine Datenquelle für die Agenten.</Txt>
    {problem?<><Txt colors={colors} muted>Der Chart konnte gerade nicht geladen werden.</Txt>
      <Btn {...{colors}} label="Chart erneut laden" onPress={()=>{setProblem(false);setAttempt(n=>n+1);}}/></>:
      <View style={{height:340}}><WebView key={item.symbol+'#'+attempt} testID="desk-inline-market-chart" source={src}
        accessibilityLabel={'Eingebetteter Kurschart '+item.title}
        originWhitelist={['*']} onShouldStartLoadWithRequest={req=>chartNavigationAllowed(req.url)}
        mixedContentMode="never" allowFileAccess={false} allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false} javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows={false} thirdPartyCookiesEnabled={false} sharedCookiesEnabled={false}
        cacheEnabled={false} incognito startInLoadingState
        onError={()=>setProblem(true)} onHttpError={e=>{if(e.nativeEvent.url===CHART_BASE)setProblem(true);}}
        style={{flex:1,backgroundColor:colors.paper}}/></View>}
  </>;
}

function EuropeCharts({colors,selection}){
  const selectedChart=europeChartFor(selection);
  const [chosen,setChosen]=useState(null);
  useEffect(()=>{setChosen(null);},[selection?.symbol]);
  const options=selectedChart&&!EUROPE_BENCHMARKS.some(x=>x.symbol===selectedChart.symbol)
    ?[selectedChart,...EUROPE_BENCHMARKS]:EUROPE_BENCHMARKS;
  const current=options.find(x=>x.symbol===(chosen??selectedChart?.symbol))??options[0];
  return <Panel title="Europa-Charts in der App" colors={colors}>
    {selection?.region==='europe'&&!selectedChart?<Txt colors={colors} muted>Für diesen Handelsplatz gibt es hier keinen kostenlosen Chart.</Txt>:null}
    <View style={st.tabs}>{options.map(option=><Btn key={option.symbol} {...{colors}} label={option.title}
      selected={current.symbol===option.symbol} onPress={()=>setChosen(option.symbol)}/>)}</View>
    <InlineMarketChart key={current.symbol} {...{colors}} item={current}/>
  </Panel>;
}

function Dashboard({colors,s,desk,networkOkay}){
  const p=normalizedPortfolio(s.portfolio),market=useMarketSelection(s),selection=market.selection;
  const q=seqArray(s.quotes).find(item=>item?.symbol===selection?.symbol);
  const tick=useDisplayedTick(desk.readTick,selection?.symbol,networkOkay&&s.market_tick===true&&selection?.available!==false);
  return <>
    <Panel title="Dashboard" colors={colors}>
      <Txt colors={colors} muted>{s.mode==='paper'?'Nur virtuelles Kapital.':'Beobachtung · keine neuen Paper-Aufträge.'}</Txt>
      <Metrics colors={colors} items={[
        ['Gesamtvermögen',money(p.equity,p.currency)],['Tagesergebnis',money(p.day_pnl,p.currency)],['Kontostand',money(p.cash,p.currency)],
        ['Realisiert',money(p.realized_pnl,p.currency)],['Unrealisiert',money(p.unrealized_pnl,p.currency)],['Gebühren',money(p.fees,p.currency)],
        ['Erfolgsquote',percent(p.win_rate)],['Maximaler Drawdown',percent(p.max_drawdown)],['Risikoauslastung',percent(p.risk_utilization)],
      ]}/>
      <Txt colors={colors} bold>Kapitalentwicklung</Txt><LineChart colors={colors} values={finiteCurve(p.equity_curve)}/>
    </Panel>
    <Panel title="Marktübersicht" colors={colors}>
      <MarketSelector {...{colors,market}}/>
      <MarketPrice {...{colors,selection,tick,saved:q}}/>
      {(tick?.source_url||q?.source_url)?<Btn {...{colors}} label="Originalquelle öffnen" role="link"
        onPress={()=>openSource(tick?.source_url??q.source_url)}/>:null}
      {q?.candles?.length?<Candles colors={colors} rows={q.candles}/>:null}
    </Panel>
    <EuropeCharts {...{colors,selection}}/>
    {s.decision?<Decision colors={colors} decision={s.decision} agents={seqArray(s.agents)}/>:null}
  </>;
}
function Portfolio({colors,s}){
  const p=normalizedPortfolio(s.portfolio), positions=seqArray(p.open_positions);
  return <Panel title="Portfolio" colors={colors}>
    <Txt colors={colors} muted>Virtuelles Paper-Konto · kein echtes Geld und keine Broker-Verbindung.</Txt>
    <Metrics colors={colors} items={[['Bargeld',money(p.cash,p.currency)],['Eigenkapital',money(p.equity,p.currency)],
      ['Offene Positionen',Array.isArray(p.open_positions)?String(positions.length):'—'],
      ['Risikoauslastung',percent(p.risk_utilization)]]}/>
    {!positions.length?<Txt colors={colors} muted>{Array.isArray(p.open_positions)?'Keine offenen Paper-Positionen.':'Keine Positionsdaten vom Server.'}</Txt>:
      positions.map((row,i)=><View key={row?.id??i} style={[st.bubble,{backgroundColor:colors.tile}]}>
        <Txt colors={colors} bold>{plain(row.symbol)} · {metric(ledgerNumber(row.quantity))} Stück</Txt>
        <Txt colors={colors} muted>Einstieg: {metric(ledgerNumber(row.entry??row.average_price))} · Stop: {metric(ledgerNumber(row.stop??row.stop_loss))} · Ziel: {metric(ledgerNumber(row.target??row.take_profit))}</Txt>
        <Txt colors={colors}>Unrealisiert: {money(ledgerNumber(row.unrealized_pnl),row.currency??p.currency)}</Txt>
      </View>)}
    <LineChart colors={colors} values={finiteCurve(p.equity_curve)}/>
  </Panel>;
}
function Roles({colors,desk,s,agents,selected,setSelected,actionOkay,messageAgent,notify}){
  const active=agents.find(a=>a.id===selected)??agents[0];
  const [draft,setDraft]=useState(null),[notice,setNotice]=useState(''),[technical,setTechnical]=useState(false);
  useEffect(()=>{setDraft(null);setNotice('');setTechnical(false);},[active?.id]);
  const recent=desk.events.filter(e=>e.actor===active?.id).slice(-8).reverse();
  function save(){
    try{
      const payload=normalizeAgentEdit(draft);
      notify('Agenteneinstellungen speichern?','Diese Änderung gilt serverseitig und bleibt auch außerhalb der App aktiv.',
        async()=>{if(await desk.command('configureAgent',active.id,payload))setDraft(null);});
    }catch(error){setNotice(error.message);}
  }
  return <Panel title="Agenten" colors={colors}>
    <View style={st.tabs}>{agents.map(a=><Pressable key={a.id} accessibilityRole="button"
      accessibilityState={{selected:a.id===active?.id}} accessibilityLabel={a.name} onPress={()=>setSelected(a.id)}
      style={[st.roleChip,{backgroundColor:colors.tile,borderColor:a.id===active?.id?(colors===dark?roleTint(a.id):colors.purple):colors.line}]}>
      <Ionicons name={roleDesign[a.id]?.icon??'person-outline'} size={16} color={colors===dark?roleTint(a.id):colors.purple}/>
      <Txt colors={colors} bold>{a.name}</Txt>
    </Pressable>)}</View>
    {active?<><View style={[st.agentIntro,{backgroundColor:colors.tile}]}>
      <Robot role={active.id} animated={runStatus(active)}/>
      <View style={st.agentIntroCopy}>
        <Txt colors={colors} bold style={st.agentIntroName}>{active.name}</Txt>
        {roleDesign[active.id]?.detail?<Txt colors={colors} muted>{roleDesign[active.id].detail}</Txt>:null}
        <Txt colors={colors} muted style={st.agentStatusText}>{agentStatusLabel(active)} · Letztes Ergebnis: {stamp(active.updated_at)} (Wien)</Txt>
      </View>
    </View>
      <Btn {...{colors}} label={active.name+' ansprechen'} onPress={()=>messageAgent(active.id)}/>
      {!draft?<><Btn {...{colors}} label={technical?'Technische Details ausblenden':'Technische Details zeigen'} onPress={()=>setTechnical(v=>!v)}/>
      {technical?<><Metrics colors={colors} items={[['Modell',plain(active.config?.model)],['Intervall',validNum(active.config?.interval_seconds)?
        metric(active.config.interval_seconds,0)+' s':'—'],['Tokenlimit',metric(active.config?.max_tokens,0)],
        ['Tageslimit',money(active.config?.budget_daily_usd,'USD')]]}/>
        {active.config?.system_prompt?<Txt colors={colors} muted>{active.config.system_prompt}</Txt>:null}
        <Txt colors={colors} muted>Berechtigungen: {seqArray(active.config?.permissions).map(x=>plain(x)).join(', ')||'Server verwaltet'}</Txt>
      </>:null}
        <Btn {...{colors}} label="Agent konfigurieren" disabled={!actionOkay||!active.config}
          onPress={()=>setDraft({...active.config})}/>
      </>:<>
        <View style={st.row}><Txt colors={colors}>Agent aktiv</Txt><Switch value={draft.enabled===true}
          accessibilityLabel="Agent aktiv" onValueChange={value=>setDraft({...draft,enabled:value})}/></View>
        {[['model','Modell'],['system_prompt','Systemanweisung'],['interval_seconds','Intervall in Sekunden'],
          ['max_tokens','Tokenlimit'],['budget_daily_usd','Tagesbudget in USD']].map(([key,label],i)=><Field key={key}
            {...{colors}} label={label} value={String(draft[key]??'')} onChangeText={v=>setDraft({...draft,[key]:v})}
            multiline={i===1} inputMode={i>=2?'decimal':'text'}/>)}
        {[['read_market','Kurse lesen'],['analyze','Analysieren'],['read_news','Meldungen lesen']].map(([key,title])=><View key={key} style={st.row}>
          <Txt colors={colors}>{title}</Txt><Switch accessibilityLabel={title} value={seqArray(draft.permissions).includes(key)}
            onValueChange={v=>setDraft({...draft,permissions:v?[...seqArray(draft.permissions),key]:seqArray(draft.permissions).filter(p=>p!==key)})}/>
        </View>)}
        {notice?<Txt colors={colors} color={colors.red}>{notice}</Txt>:null}
        <Btn {...{colors}} label="Speichern" disabled={!actionOkay} onPress={save}/>
        <Btn {...{colors}} label="Bearbeitung abbrechen" onPress={()=>{setDraft(null);setNotice('');}}/>
      </>}
      <Txt colors={colors} bold>Analysen und Aufgaben</Txt>
      {!recent.length?<Txt colors={colors} muted>Noch kein Ereignis für diesen Agenten.</Txt>:
        recent.map(e=><Event key={e.seq} {...{colors,e,agents}}/>)}
    </>:<Txt colors={colors} muted>Keine Agentendaten vom Server.</Txt>}
  </Panel>;
}
function Chat({colors,desk,agents,target,setTarget,queueOkay,visible,onClose}){
  const [draft,setDraft]=useState(''),[count,setCount]=useState(24),[pick,setPick]=useState(false);
  const [atEnd,setAtEnd]=useState(true),[sending,setSending]=useState(false);
  const pending=useRef(null),locked=useRef(false),follow=useRef(true),scroll=useRef(null);
  const {width}=useWindowDimensions();
  const chat=useMemo(()=>deskMessages(desk.events),[desk.events]);
  const rows=useMemo(()=>messengerRows(chat.slice(-count)),[chat,count]);
  const recipient=agents.some(a=>a.id===target)?target:'all';
  const displayName=recipient==='all'?'Alle':roleOf(recipient,agents).name;
  const jump=animated=>scroll.current?.scrollToEnd({animated});
  useEffect(()=>{
    if(visible){follow.current=true;setAtEnd(true);const t=setTimeout(()=>jump(false),120);return()=>clearTimeout(t);}
    setPick(false);
  },[visible]);
  async function send(){
    const text=draft.trim();
    if(!text||!queueOkay||locked.current)return;
    const same=pending.current?.text===text&&pending.current?.target===recipient;
    const intent=same?pending.current:{text,target:recipient,id:deskRequestId()};
    pending.current=intent;locked.current=true;setSending(true);
    try{
      if(await desk.command('chat',intent.text,intent.target,intent.id)){
        setDraft(old=>old.trim()===intent.text?'':old);pending.current=null;
        follow.current=true;setAtEnd(true);jump(true);
      }
    }finally{locked.current=false;setSending(false);}
  }
  const compact=width<360;
  const own=colors===dark?'#18483F':'#DBF0DF';
  return <Modal visible={visible} animationType="none" presentationStyle="fullScreen" onRequestClose={onClose}>
    <SafeAreaProvider><SafeAreaView style={[st.messenger,{backgroundColor:colors.paper}]}>
    <KeyboardAvoidingView style={st.messenger}
      behavior={Platform.OS==='ios'?'padding':undefined}>
      <View style={[st.messengerHeader,{backgroundColor:colors.bg,borderColor:colors.line}]}>
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Zurück zum Trading-Desk" style={st.chatIcon}>
          <Txt colors={colors} bold style={st.chatArrow}>‹</Txt></Pressable>
        <View style={st.chatTitle}>
          <Text accessibilityRole="header" style={[st.chatHeading,{color:colors.ink}]}>Gruppenchat</Text>
          <Txt colors={colors} muted style={st.chatMeta}>Trading-Desk · {agents.length} Agenten</Txt>
        </View>
        <Pressable onPress={()=>setPick(v=>!v)} accessibilityRole="button" accessibilityLabel="Empfänger auswählen"
          accessibilityState={{expanded:pick}} style={[st.chatPicker,{borderColor:colors.line}]}>
          <Txt colors={colors} bold numberOfLines={1}>{displayName} ▾</Txt>
        </Pressable>
      </View>
      {pick?<View style={[st.chatRecipients,{backgroundColor:colors.bg,borderColor:colors.line}]}>
        {[{id:'all',name:'Alle'},...agents].map(a=><Btn key={a.id} {...{colors}} label={a.name}
          selected={recipient===a.id} onPress={()=>{setTarget(a.id);setPick(false);}}/>)}
      </View>:null}
      <View style={st.chatBody}>
        <ScrollView ref={scroll} style={st.messenger} contentContainerStyle={st.chatContent}
          keyboardShouldPersistTaps="handled" scrollEventThrottle={32}
          maintainVisibleContentPosition={{minIndexForVisible:1}}
          onContentSizeChange={()=>{if(follow.current)jump(false);}}
          onScroll={({nativeEvent:n})=>{
            const near=n.contentSize.height-n.layoutMeasurement.height-n.contentOffset.y<80;
            follow.current=near;setAtEnd(near);
          }}>
          <View style={st.chatHistory}>
            {chat.length>count?<Pressable accessibilityRole="button" onPress={()=>{follow.current=false;setCount(count+24);}} style={st.chatHistoryButton}>
              <Txt colors={colors} muted style={st.chatMeta}>Ältere Nachrichten zeigen</Txt>
            </Pressable>:null}
          </View>
          {!rows.length?<Txt colors={colors} muted style={st.chatEmpty}>Noch keine Nachrichten.{queueOkay?' Schreib den Agenten.':''}</Txt>:null}
          {rows.map(({event:e,actorId,mine,day,time,newDay,showSender})=>{
            const actor=roleOf(actorId,agents);
            return <View key={e.seq}>
              {newDay&&day?<View style={st.chatDay}><Txt colors={colors} muted style={st.chatMeta}>{day}</Txt></View>:null}
              <View style={[st.chatLine,mine&&st.chatMine]}>
                {!mine?<View style={st.chatAvatarSlot}>{showSender?<Robot role={actor.id} small/>:null}</View>:null}
                <View style={[st.chatBubble,{backgroundColor:mine?own:colors.tile},mine?st.chatBubbleMine:st.chatBubbleOther]}>
                  {showSender?<Txt colors={colors} bold style={st.chatName}>{actor.name}</Txt>:null}
                  <Txt colors={colors}>{eventText(e)||plain(e.type,'Desk-Ereignis')}</Txt>
                  <View style={st.chatFoot}>
                    <Txt colors={colors} muted style={st.chatMeta}>{[statusText(e.status),time].filter(Boolean).join(' · ')}</Txt>
                  </View>
                </View>
              </View>
            </View>;
          })}
        </ScrollView>
        {!atEnd?<Pressable onPress={()=>{follow.current=true;setAtEnd(true);jump(true);}} accessibilityRole="button"
          accessibilityLabel="Zu den neuesten Nachrichten" style={[st.chatJump,{backgroundColor:colors.tile,borderColor:colors.line}]}>
          <Txt colors={colors} bold>↓</Txt>
        </Pressable>:null}
      </View>
      <View style={[st.chatComposer,{backgroundColor:colors.bg,borderColor:colors.line}]}>
        {!queueOkay?<Txt colors={colors} muted style={st.chatMeta}>Senden gerade nicht verfügbar.</Txt>:null}
        <View style={st.chatInputRow}>
          <TextInput value={draft} onChangeText={setDraft} maxLength={1000}
            returnKeyType="send" onSubmitEditing={()=>void send()} blurOnSubmit={false}
            accessibilityLabel="Nachricht schreiben" placeholder={compact?'Nachricht':'Nachricht schreiben'}
            placeholderTextColor={colors.muted} style={[st.input,st.chatInput,{color:colors.ink,backgroundColor:colors.paper,borderColor:colors.line}]}/>
          <Pressable disabled={!queueOkay||!draft.trim()||sending} accessibilityRole="button" accessibilityLabel="Nachricht senden"
            accessibilityState={{disabled:!queueOkay||!draft.trim()||sending}}
            onPress={()=>void send()} style={[st.chatSend,{backgroundColor:own,opacity:!queueOkay||!draft.trim()||sending ? .48 : 1}]}>
            <Txt colors={colors} bold style={st.chatSendIcon}>➤</Txt>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
    </SafeAreaView></SafeAreaProvider>
  </Modal>;
}
function Event({colors,e,agents}){
  const actor=roleOf(e.payload?.actor==='user'?'user':e.actor,agents);
  return <View style={st.row}>
    <Robot role={actor.id} small/>
    <View style={[st.bubble,{backgroundColor:colors.tile,flex:1}]}>
      <Txt colors={colors} bold>{actor.name} · {stamp(e.at)} (Wien)</Txt>
      <Txt colors={colors} muted>{statusText(e.status)}</Txt>
      <Txt colors={colors}>{eventText(e)||plain(e.type,'Desk-Ereignis')}</Txt>
    </View>
  </View>;
}
function History({colors,desk,agents,s}){
  const [limit,setLimit]=useState(18);
  const events=[...desk.events].reverse(),trades=normalizedPortfolio(s.portfolio).history;
  return <><Panel title="Historie" colors={colors}>
    {!events.length?<Txt colors={colors} muted>Noch keine bestätigten Ereignisse.</Txt>:null}
    {events.slice(0,limit).map(e=><Event key={e.seq} {...{colors,e,agents}}/>)}
    {events.length>limit?<Btn {...{colors}} label="Ältere Ereignisse" onPress={()=>setLimit(limit+18)}/>:null}
  </Panel><Panel title="Paper-Handelshistorie" colors={colors}>
    {!trades.length?<Txt colors={colors} muted>Keine abgeschlossenen Paper-Trades vom Server gemeldet.</Txt>:null}
    {trades.slice(-25).reverse().map((item,i)=><View key={item?.id??i} style={[st.bubble,{backgroundColor:colors.tile}]}>
      <Txt colors={colors} bold>{plain(item.symbol)} · {stamp(item.at??item.closed_at)}</Txt>
      <Txt colors={colors}>{money(ledgerNumber(item.pnl??item.realized),item.currency??s.portfolio?.currency)} · Gebühr: {metric(ledgerNumber(item.fee))}</Txt>
    </View>)}
  </Panel></>;
}
function CostView({colors,s}){
  const costs=s.costs??{}, limits=costs.limits??{};
  const agents=Array.isArray(costs.agents)?costs.agents:Object.entries(costs.agents??{}).map(([id,item])=>({id,...item}));
  return <>
    <Txt colors={colors} bold>Kosten und Budgets</Txt>
    {limits.paid_enabled===false?<Txt colors={colors} muted>Externe kostenpflichtige Modelle sind am Server nicht aktiv.</Txt>:null}
    <Metrics colors={colors} items={[['Tokens',metric(costs.tokens,0)],['API-Kosten',money(costs.usd,'USD')],
      ['Serverkosten',money(costs.server_usd,'USD')],['Tagesbudget',money(limits.daily_usd,'USD')],
      ['Monatsbudget',money(limits.monthly_usd,'USD')],['Kosten je Analyse',money(costs.per_analysis_usd,'USD')]]}/>
    {agents.map((item,i)=><Txt key={item?.id??i} colors={colors} muted>
      {plain(item.name??item.id)} · {metric(item.tokens,0)} Tokens · {money(item.usd,'USD')}</Txt>)}
    <Txt colors={colors} muted>Fehlende Kostenwerte sind unbekannt, nicht null. Es werden keine neuen Anbieter-Schlüssel in der App gespeichert.</Txt>
  </>;
}
function Panel({title,colors,children}){
  return <View style={[st.panel,{backgroundColor:colors.bg,borderColor:colors.line}]}>
    <Text accessibilityRole="header" style={[st.heading,{color:colors.ink}]}>{title}</Text>{children}</View>;
}
function Txt({colors,muted,bold,color,style,children,...rest}){
  return <Text {...rest} style={[st.text,{color:color??(muted?colors.muted:colors.ink),
    fontWeight:bold?'800':'400'},style]}>{children}</Text>;
}
function Btn({colors,label,onPress,selected,disabled,role='button'}){
  return <Pressable onPress={onPress} disabled={disabled} accessibilityRole={role} accessibilityLabel={label}
    accessibilityState={{selected,disabled}} style={[st.btn,{opacity:disabled ? .56 : 1,
      backgroundColor:colors.tile,borderColor:selected?colors.purple:colors.line}]}>
    <Txt colors={colors} bold color={selected?colors.purple:colors.ink}>{label}</Txt></Pressable>;
}
function Field({colors,label,value,onChangeText,maxLength=4000,...props}){
  return <TextInput value={value} onChangeText={onChangeText} maxLength={maxLength} accessibilityLabel={label}
    placeholder={label} placeholderTextColor={colors.muted} style={[st.input,{backgroundColor:colors.paper,
      borderColor:colors.line,color:colors.ink}]} {...props}/>;
}
function Metrics({colors,items}){
  return <View style={st.metrics}>{items.map(([label,value])=><View key={label} style={[st.metric,{backgroundColor:colors.tile}]}>
    <Txt colors={colors} muted>{label}</Txt><Txt colors={colors} bold>{value}</Txt></View>)}</View>;
}
function useReducedMotion(){
  const [reduce,setReduce]=useState(true);
  useEffect(()=>{
    let active=true;AccessibilityInfo.isReduceMotionEnabled().then(v=>{if(active)setReduce(v);}).catch(()=>{});
    const sub=AccessibilityInfo.addEventListener('reduceMotionChanged',setReduce);
    return ()=>{active=false;sub.remove();};
  },[]);
  return reduce;
}
function usePulse(active,distance,duration){
  const reduced=useReducedMotion(),val=useRef(new Animated.Value(0)).current;
  useEffect(()=>{
    if(reduced||!active){val.setValue(0);return;}
    const anim=Animated.loop(Animated.sequence([
      Animated.timing(val,{toValue:distance,duration,useNativeDriver:true}),
      Animated.timing(val,{toValue:0,duration,useNativeDriver:true}),
    ]));
    anim.start();return()=>anim.stop();
  },[active,reduced,val,distance,duration]);
  return val;
}
function Robot({role,animated=false,small=false}){
  const position=usePulse(animated,-3,620);
  const tint=roleTint(role), icon=roleDesign[role]?.icon??'sparkles-outline';
  const face='#25324D';
  if(small)return <View accessible={false} style={[st.smallRobot,{backgroundColor:tint}]}>
    <Ionicons name={icon} size={16} color={face}/></View>;
  return <Animated.View accessible={false} style={[st.robotShell,{backgroundColor:tint,transform:[{translateY:position}]}]}>
    <View style={[st.robotAntenna,{backgroundColor:tint}]}/>
    <View style={st.robotFace}>
      <View style={st.robotEyes}><View style={[st.robotEye,{backgroundColor:tint}]}/><View style={[st.robotEye,{backgroundColor:tint}]}/></View>
      <View style={[st.robotSmile,{borderColor:tint}]}/>
    </View>
    <View style={st.robotBadge}><Ionicons name={icon} size={10} color={face}/></View>
  </Animated.View>;
}
function AnimatedSky({day}){
  const drift=usePulse(true,14,3500);
  return <>
    <Animated.View accessible={false} style={[st.sun,{backgroundColor:day?'#E7B948':'#F4E7BF',transform:[{translateX:drift}]}]}/>
    <View accessible={false} style={st.skyline}>{skyline.map((h,i)=><View key={i} style={[st.building,{height:h,
      backgroundColor:day?'#60809E':i%3===0?'#394062':'#252F51'}]}>
      {i%3===0?<View style={{width:3,height:4,margin:4,backgroundColor:'#F3D28C'}}/>:null}</View>)}</View>
  </>;
}
function Candles({colors,rows}){
  const candles=validCandles(rows);
  if(!candles.length)return <Txt colors={colors} muted>Keine bestätigten Kerzendaten. Es wird nichts ergänzt.</Txt>;
  const min=Math.min(...candles.map(c=>c.low)),max=Math.max(...candles.map(c=>c.high));
  const size=120,span=max-min||1,y=n=>size-(n-min)/span*size;
  const maxVol=Math.max(0,...candles.map(c=>c.volume??0)),hasVolume=candles.some(c=>validNum(c.volume));
  return <>
    <View style={[st.candles,{height:size,backgroundColor:colors.paper}]} accessible accessibilityLabel="Bestätigte Kurskerzen">
      {candles.map(c=>{const cColor=c.close>=c.open?colors.green:colors.red,bodyTop=y(Math.max(c.open,c.close));
        return <View key={c.time} style={st.candle}>
          <View style={{position:'absolute',top:y(c.high),width:1,height:Math.max(1,y(c.low)-y(c.high)),backgroundColor:cColor}}/>
          <View style={{position:'absolute',top:bodyTop,width:'64%',height:Math.max(2,y(Math.min(c.open,c.close))-bodyTop),backgroundColor:cColor}}/>
        </View>;})}
    </View>
    <Txt colors={colors} muted>{stamp(candles[0].time)} bis {stamp(candles.at(-1).time)} (Wien)</Txt>
    {hasVolume?<View accessible accessibilityLabel="Bestätigtes Quellenvolumen" style={[st.volume,{backgroundColor:colors.paper}]}>
      {candles.map(c=><View key={c.time} style={{flex:1,height:validNum(c.volume)?Math.max(c.volume>0?2:0,32*c.volume/(maxVol||1)):0,
        backgroundColor:colors.purple}}/>)}
    </View>:<Txt colors={colors} muted>Kein bestätigtes Volumen für die angezeigten Kerzen.</Txt>}
  </>;
}
function LineChart({colors,values,small=false}){
  const [width,setWidth]=useState(0),height=small?19:76;
  const points=useMemo(()=>priceLine(values,width,small?22:height),[values,width,height,small]);
  if(values.length<2)return small?<Txt colors={colors} muted>—</Txt>:<Txt colors={colors} muted>Noch kein bestätigter Verlauf.</Txt>;
  return <View accessible accessibilityLabel="Linienverlauf" onLayout={e=>setWidth(Math.floor(e.nativeEvent.layout.width))}
    style={{height,alignSelf:'stretch',overflow:'hidden',backgroundColor:colors.paper}}>
    {points.slice(1).map((b,i)=>{const a=points[i],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
      return <View key={i} style={{position:'absolute',height:2,width:len,left:(a.x+b.x-len)/2,top:(a.y+b.y)/2,
          backgroundColor:colors.green,transform:[{rotate:Math.atan2(dy,dx)+'rad'}]}}/>;})}
  </View>;
}
const st=StyleSheet.create({
  stack:{gap:10},
  tabs:{flexDirection:'row',flexWrap:'wrap',gap:6},
  panel:{gap:9,borderRadius:20,borderWidth:1,padding:12},
  heading:{fontSize:21,fontWeight:'900'},
  row:{flexDirection:'row',gap:7,alignItems:'flex-start'},
  text:{fontSize:14,lineHeight:20,flexShrink:1},
  btn:{minHeight:44,justifyContent:'center',alignItems:'center',borderRadius:9,borderWidth:1,paddingHorizontal:9,paddingVertical:5},
  input:{minHeight:47,borderWidth:1,borderRadius:9,paddingHorizontal:9,paddingVertical:6},
  sky:{minHeight:90,padding:9,borderRadius:8,overflow:'hidden',gap:3},
  sun:{position:'absolute',right:27,top:15,width:20,height:20,borderRadius:11},
  skyline:{position:'absolute',bottom:0,left:1,right:1,flexDirection:'row',alignItems:'flex-end',gap:2},
  building:{flex:1,borderTopLeftRadius:2,borderTopRightRadius:2},
  desks:{gap:5,flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between'},
  desk:{gap:6,minHeight:104,borderWidth:1,borderRadius:14,padding:6,alignItems:'center',justifyContent:'center'},
  monitor:{width:'95%',alignItems:'center',borderWidth:1,borderRadius:4,padding:2},
  messenger:{flex:1},
  messengerHeader:{flexDirection:'row',alignItems:'center',gap:6,paddingHorizontal:10,paddingVertical:7,borderBottomWidth:1},
  chatIcon:{width:44,minHeight:44,justifyContent:'center',alignItems:'center'},
  chatArrow:{fontSize:35,lineHeight:39},chatTitle:{flex:1,minWidth:0},chatHeading:{fontSize:18,fontWeight:'800'},
  chatPicker:{maxWidth:'42%',minHeight:44,justifyContent:'center',borderRadius:20,borderWidth:1,paddingHorizontal:10},
  chatRecipients:{flexDirection:'row',flexWrap:'wrap',gap:5,padding:8,borderBottomWidth:1},
  chatBody:{flex:1},chatContent:{gap:5,paddingHorizontal:10,paddingBottom:10,flexGrow:1},
  chatHistory:{alignItems:'center',minHeight:1},chatHistoryButton:{minHeight:44,paddingHorizontal:12,justifyContent:'center'},
  chatEmpty:{alignSelf:'center',paddingTop:20},chatDay:{alignItems:'center',marginTop:8,marginBottom:6},
  chatLine:{flexDirection:'row',gap:5,alignItems:'flex-start'},chatMine:{justifyContent:'flex-end'},
  chatAvatarSlot:{width:29,minHeight:26},chatBubble:{maxWidth:'82%',paddingHorizontal:10,paddingVertical:6,borderRadius:14,gap:2,flexShrink:1},
  chatBubbleMine:{borderBottomRightRadius:4},chatBubbleOther:{borderTopLeftRadius:4},chatName:{fontSize:13,lineHeight:17},
  chatFoot:{alignItems:'flex-end'},chatMeta:{fontSize:11,lineHeight:15},
  chatJump:{position:'absolute',right:12,bottom:9,width:44,height:44,borderRadius:22,borderWidth:1,alignItems:'center',justifyContent:'center'},
  chatComposer:{paddingHorizontal:9,paddingVertical:7,borderTopWidth:1,gap:3},
  chatInputRow:{flexDirection:'row',alignItems:'center',gap:7},chatInput:{flex:1,minWidth:0,borderRadius:22,paddingHorizontal:14},
  chatSend:{width:48,height:48,borderRadius:24,justifyContent:'center',alignItems:'center'},chatSendIcon:{fontSize:19,lineHeight:24},
  bubble:{borderRadius:8,padding:7,gap:3},
  connectionRow:{flexDirection:'row',alignItems:'center',gap:7},
  statusDot:{width:7,height:7,borderRadius:4},
  deskNav:{flexDirection:'row',flexWrap:'wrap',gap:6,justifyContent:'flex-start'},
  deskTab:{minHeight:55,flexGrow:1,alignItems:'center',justifyContent:'center',gap:2,paddingHorizontal:3,paddingVertical:5,borderWidth:1,borderRadius:13},
  deskTabLabel:{fontSize:12,lineHeight:16,textAlign:'center'},agentName:{fontSize:13,lineHeight:17,textAlign:'center'},
  agentStatus:{flexDirection:'row',alignItems:'center',gap:4,paddingHorizontal:6,paddingVertical:2,borderRadius:9},
  agentStatusText:{fontSize:11,lineHeight:15},
  roleChip:{flexDirection:'row',alignItems:'center',gap:5,paddingHorizontal:8,paddingVertical:4,minHeight:44,borderRadius:13,borderWidth:1},
  agentIntro:{flexDirection:'row',alignItems:'center',gap:12,padding:12,borderRadius:14},
  agentIntroCopy:{flex:1,minWidth:0,gap:2},agentIntroName:{fontSize:18,lineHeight:23},
  smallRobot:{width:26,height:26,borderRadius:9,alignItems:'center',justifyContent:'center'},
  robotShell:{width:38,height:31,borderRadius:10,marginTop:4,marginBottom:2,alignItems:'center',justifyContent:'center'},
  robotAntenna:{width:5,height:7,borderRadius:3,position:'absolute',top:-5,left:16},
  robotFace:{width:29,height:20,borderRadius:7,backgroundColor:'#25324D',alignItems:'center',justifyContent:'center',gap:2},
  robotEyes:{flexDirection:'row',gap:8},robotEye:{width:4,height:4,borderRadius:2},
  robotSmile:{width:9,height:4,borderBottomWidth:1.5,borderBottomLeftRadius:5,borderBottomRightRadius:5},
  robotBadge:{position:'absolute',bottom:-3,right:-4,width:15,height:15,borderRadius:8,backgroundColor:'#F3F4FC',justifyContent:'center',alignItems:'center'},
  flip:{flexDirection:'row',flexWrap:'wrap',gap:4,backgroundColor:'#141522',borderRadius:8,padding:7},
  letter:{fontSize:18,fontWeight:'900',color:'#F4F4FA',backgroundColor:'#333544',borderRadius:3,minWidth:20,
    paddingHorizontal:2,paddingVertical:6,textAlign:'center'},
  metrics:{flexDirection:'row',flexWrap:'wrap',gap:7},
  metric:{flexBasis:92,flexGrow:1,borderRadius:7,padding:6},
  candles:{flexDirection:'row',borderRadius:6,overflow:'hidden'},
  candle:{flex:1,alignItems:'center'},
  volume:{flexDirection:'row',alignItems:'flex-end',height:32,gap:1},
});
