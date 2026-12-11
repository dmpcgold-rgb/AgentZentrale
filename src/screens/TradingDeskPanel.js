import React, {useMemo,useState} from 'react';
import {Linking,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import {DESK_MARKETS,tradingDesk} from '../core/trading-desk.js';
import {Card,Muted} from '../components/Kit';
import {T} from '../theme.js';

const palette=['#FFAD8C','#FFCB7B','#70E1CE','#93C4FF','#9DE1AA','#C6A7FF'];
const colors={KAUFEN:T.green,WARTEN:'#FFD88F',LASSEN:T.red};
const fmt=v=>v.toLocaleString('de-AT',{maximumFractionDigits:2});
const time=t=>t&&Number.isFinite(Date.parse(t))?new Intl.DateTimeFormat('de-AT',{
  timeZone:'Europe/Vienna',dateStyle:'short',timeStyle:'short'}).format(new Date(t)):'—';
const open=url=>void Linking.openURL(url).catch(()=>{});
export default function TradingDeskPanel({report,server}){
  const [id,setId]=useState('NASDAQCOM'),[section,setSection]=useState('index'),[active,setActive]=useState(0);
  const localDesk=useMemo(()=>tradingDesk(report,id),[report,id]);
  const serverDesk=server?.desks?.find(row=>row.id===id);
  const age=Date.now()-Date.parse(server?.checkedAt);
  const onServer=Array.isArray(serverDesk?.roles)&&serverDesk.roles.length===6&&
    Array.isArray(serverDesk.points)&&Array.isArray(serverDesk.candidates)&&age>=0&&age<35*60_000;
  const history=onServer?server.history.filter(h=>h.id===id).slice(-4).reverse():[];
  const desk=onServer?serverDesk:localDesk;
  const role=desk.roles[active], bars=desk.points;
  const min=Math.min(...bars),max=Math.max(...bars);
  return <View>
    <Card>
      <Text accessibilityRole="header" style={s.title}>Trading-Desk</Text>
      <Muted>Sechs Analyse-Rollen · keine automatische Order</Muted>
      <Muted style={{marginTop:8}}>{onServer?'Server · Alle '+server.intervalMinutes+' Min. · Letzte Prüfung '+time(server.checkedAt)+' (Wien)':
        'Geräteprüfung · Kein bestätigter 24/7-Serverlauf'}</Muted>
      <View style={s.wrap}>
        {[['index','Indizes'],['stock','Aktien'],['etf','ETFs']].map(([key,label])=><Choice key={key}
          label={label} selected={section===key} press={()=>{setSection(key);setActive(0);}} />)}
      </View>
      {section==='index'?<>
      <View style={s.wrap}>{DESK_MARKETS.map(f=><Choice key={f.id} label={f.name} selected={id===f.id}
        press={()=>{setId(f.id);setActive(0);}} />)}</View>
      <View style={s.chart}>
        <Text style={s.name}>{desk.name}</Text>
        <Text style={s.title}>{Number.isFinite(desk.last)?fmt(desk.last)+' Pkt.':'—'}</Text>
        <Muted>{desk.asOf?'Schlusskurs · '+desk.asOf:'Kein Schlusskurs verfügbar'}</Muted>
        {bars.length>2?<View style={s.bars} accessibilityLabel="Verlauf der letzten verfügbaren Schlusskurse">
          {bars.map((v,i)=><View key={i} style={{flex:1,borderRadius:3,height:9+43*(v-min)/Math.max(max-min,0.0001),
            backgroundColor:i===bars.length-1?'#8D72FF':'#506180'}}/>)}
        </View>:null}
      </View>
      </>:null}
    </Card>
    {section!=='index'?<Watchlist key={section} kind={section} data={server?.watchlist}/>:<>
    <Card>
      <Text style={s.eyebrow}>DESK · ANALYSE</Text>
      <Text accessibilityLabel={'Desk-Urteil: '+desk.verdict} style={[s.verdict,{color:colors[desk.verdict]}]}>{desk.verdict}</Text>
      <Muted>{desk.reason}</Muted>
      <Muted style={{marginTop:8}}>Kein Kaufauftrag und keine persönliche Anlageempfehlung.</Muted>
    </Card>
    <Card>
      <Text accessibilityRole="header" style={s.title}>Sechs Rollen</Text>
      <View style={s.wrap}>{desk.roles.map((r,i)=><Choice key={r.label} label={r.label} selected={active===i}
        press={()=>setActive(i)} accent={palette[i]}/>)}</View>
      <Text style={[s.name,{color:palette[active]}]}>{role.label} · {role.state}</Text>
      <Muted style={{marginVertical:6}}>{role.detail}</Muted>
      {role.url?<Pressable accessibilityRole="link" onPress={()=>open(role.url)} style={s.link}>
        <Text style={s.linkText}>Kursquelle öffnen</Text></Pressable>:null}
      {active===1?desk.candidates.map(n=><Pressable accessibilityRole="link" key={n.url} onPress={()=>open(n.url)} style={s.link}>
        <Text style={s.linkText}>{n.title}</Text><Muted>{n.source} · {time(n.date)}</Muted>
      </Pressable>):null}
    </Card>
    <Card>
      <Text accessibilityRole="header" style={s.name}>Nachkontrolle</Text>
      <Muted>Vergleicht frühere Desk-Urteile mit dem nächsten beobachteten Schlusskurs. Kein Gewinn- oder Verlustnachweis.</Muted>
      {history.length?history.map(h=><View key={h.asOf} style={{paddingVertical:6}}>
        <Text style={{color:T.text,fontWeight:'700'}}>{h.asOf} · {h.verdict}</Text>
        <Muted>{h.review?'Kursänderung bis '+h.review.asOf+': '+(h.review.change>=0?'+':'')+fmt(h.review.change)+' %':
          'Nächster neuer Schlusskurs steht aus.'}</Muted>
      </View>):<Muted style={{marginTop:8}}>Noch keine bestätigte Server-Historie.</Muted>}
    </Card></>}
  </View>;
}
function Watchlist({kind,data}){
  const [query,setQuery]=useState(''),[limit,setLimit]=useState(16),[picked,setPicked]=useState(null);
  const rows=(Array.isArray(data?.rows)?data.rows:[]).slice(0,350).filter(x=>x?.kind===kind&&
    typeof x.isin==='string'&&typeof x.name==='string');
  const needle=query.trim().toLowerCase();
  const matches=rows.filter(x=>x.isin.toLowerCase().includes(needle)||x.name.toLowerCase().includes(needle));
  const result=matches.slice(0,limit);
  const age=Date.now()-Date.parse(data?.checkedAt);
  const stale=!Number.isFinite(age)||age<0||age>=35*60_000;
  const source=kind==='stock'?'https://www.wienerborse.at/marktdaten/statistiken/tagesstatistiken/tagesstatistik-download/':
     'https://www.wienerborse.at/exchange-traded-funds/';
  return <Card>
    <Text accessibilityRole="header" style={s.name}>{kind==='stock'?'Aktien-Watchlist':'ETF-Watchlist'}</Text>
    <Muted style={{marginBottom:8}}>Wiener Börse · {rows.length} Titel · {kind==='stock'?
      'Tagesstatistik, kein Live-Kurs':'verzögerte Preise, keine bestätigten Schlusskurse'}</Muted>
    <TextInput value={query} onChangeText={v=>{setQuery(v.slice(0,60));setLimit(16);setPicked(null);}}
      accessibilityLabel="Name oder ISIN suchen" placeholder="Name oder ISIN suchen" placeholderTextColor={T.muted}
      autoCorrect={false} style={s.input}/>
    {stale||data?.down?.includes(kind)?<Muted style={{marginTop:8}}>Quelle noch nicht bestätigt oder teilweise nicht erreichbar.</Muted>:null}
    {result.map(row=><Pressable accessibilityRole="button" key={row.isin} style={s.asset}
      onPress={()=>setPicked(picked===row.isin?null:row.isin)}>
      <Text style={s.name}>{row.name}</Text>
      <Muted>{row.isin} · {Number.isFinite(row.last)?fmt(row.last):'—'} · {row.asOf}{row.time?' '+row.time:''}</Muted>
      <Text style={{color:row.change>0?T.green:row.change<0?T.red:T.muted,fontWeight:'700'}}>
        {Number.isFinite(row.change)?(row.change>0?'+':'')+fmt(row.change)+' % zum Vortag':'Vortagesvergleich fehlt'}
        {stale||row.stale?' · gespeicherter Stand':''}
      </Text>
      {picked===row.isin?<Muted style={{marginTop:3}}>Börsenplatz Wien. Keine Order und keine persönliche Anlageempfehlung.</Muted>:null}
    </Pressable>)}
    {!result.length?<Muted style={{marginTop:8}}>{rows.length?'Keine passenden Titel.':'Noch keine bestätigte Server-Watchlist.'}</Muted>:null}
    {matches.length>limit?<Choice label="Mehr Titel anzeigen" press={()=>setLimit(limit+16)} />:null}
    <Pressable accessibilityRole="link" onPress={()=>open(source)} style={s.link}>
      <Text style={s.linkText}>Kursquelle öffnen</Text>
    </Pressable>
  </Card>;
}
function Choice({label,selected,press,accent=T.accent}){
  return <Pressable onPress={press} accessibilityRole="button" accessibilityState={{selected}}
    style={[s.choice,selected&&{borderColor:accent}]}>
    <Text style={{color:selected?accent:T.text,fontWeight:'800'}}>{label}</Text>
  </Pressable>;
}
const s=StyleSheet.create({
  title:{fontSize:24,lineHeight:31,color:T.text,fontWeight:'900'},
  name:{fontSize:17,fontWeight:'800',color:T.text},
  eyebrow:{color:T.muted,fontWeight:'800',letterSpacing:1},
  verdict:{fontWeight:'900',fontSize:34,letterSpacing:2,marginVertical:3},
  wrap:{flexDirection:'row',flexWrap:'wrap',gap:7,marginVertical:10},
  choice:{borderRadius:10,borderWidth:1,borderColor:T.line,minHeight:44,justifyContent:'center',paddingHorizontal:10,backgroundColor:T.surface2},
  input:{minHeight:45,paddingHorizontal:12,borderWidth:1,borderColor:T.line,borderRadius:10,color:T.text,backgroundColor:T.surface2},
  asset:{gap:3,paddingVertical:9,borderBottomWidth:1,borderBottomColor:T.line},
  chart:{backgroundColor:T.bg,borderRadius:12,padding:12,marginTop:6},
  bars:{flexDirection:'row',alignItems:'flex-end',gap:3,height:58,marginTop:4},
  link:{minHeight:44,justifyContent:'center',marginTop:4},
  linkText:{color:T.accent,fontWeight:'700'},
});
