import React, {useMemo,useState} from 'react';
import {Linking,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import {DESK_MARKETS,tradingDesk} from '../core/trading-desk.js';
import {deskBrief,priceLine,watchlistAssetDesk} from '../core/trading-desk-board.js';
import DeskCockpit from './DeskCockpit.js';
import {Card,Muted} from '../components/Kit';
import {T} from '../theme.js';

const palette=['#B75435','#8A5E05','#167461','#325DAB','#2C773F','#6947AB'];
const paper={ink:'#192438',muted:'#465066',line:'#DDD9E4',surface:'#F8F6FB',purple:'#6346CC'};
const fmt=v=>v.toLocaleString('de-AT',{maximumFractionDigits:2});
const time=t=>t&&Number.isFinite(Date.parse(t))?new Intl.DateTimeFormat('de-AT',{
  timeZone:'Europe/Vienna',dateStyle:'short',timeStyle:'short'}).format(new Date(t)):'—';
const open=url=>void Linking.openURL(url).catch(()=>{});
export default function TradingDeskPanel({report,server}){
  const [id,setId]=useState('NASDAQCOM'),[section,setSection]=useState('index'),[active,setActive]=useState(null),[question,setQuestion]=useState(null),[overview,setOverview]=useState(true);
  const localDesk=useMemo(()=>tradingDesk(report,id),[report,id]);
  const serverDesk=server?.desks?.find(row=>row.id===id);
  const age=Date.now()-Date.parse(server?.checkedAt);
  const onServer=Array.isArray(serverDesk?.roles)&&serverDesk.roles.length===6&&
    Array.isArray(serverDesk.points)&&Array.isArray(serverDesk.candidates)&&age>=0&&age<35*60_000;
  const history=onServer?(Array.isArray(server.history)?server.history:[]).filter(h=>h.id===id).slice(-4).reverse():[];
  const desk=onServer?serverDesk:localDesk;
  const brief=useMemo(()=>deskBrief(desk),[desk]);
  const sourceNotice=onServer?'Server · Alle '+server.intervalMinutes+' Min. · Letzte Prüfung '+time(server.checkedAt)+' (Wien)':'Geräteprüfung · Kein bestätigter 24/7-Serverlauf';
  const resetDetail=()=>{setActive(null);setQuestion(null);};
  return <View>
    <Card>
      <Text accessibilityRole="header" style={s.title}>{section==='index'?'Markt auswählen':'Titel auswählen'}</Text>
      {!overview&&section==='index'?<Muted style={{marginTop:8}}>{sourceNotice}</Muted>:null}
      <View style={s.wrap}>
        {[['index','Indizes'],['stock','Aktien'],['etf','ETFs']].map(([key,label])=><Choice key={key}
          label={label} selected={section===key} press={()=>{setSection(key);resetDetail();}} />)}
      </View>
      {section==='index'?<>
      <View style={s.wrap}>{DESK_MARKETS.map(f=><Choice key={f.id} label={f.name} selected={id===f.id}
        press={()=>{setId(f.id);resetDetail();}} />)}</View>
      {!overview?<View style={s.chart}>
        <Text style={s.name}>{desk.name}</Text>
        <Text style={s.title}>{Number.isFinite(desk.last)?fmt(desk.last)+' Pkt.':'—'}</Text>
        <Muted>{desk.asOf?'Schlusskurs · '+desk.asOf:'Kein Schlusskurs verfügbar'}</Muted>
        <PriceChart points={desk.points}/>
        <Muted>{brief.volume?'Volumen '+brief.volume+'× Basis':'Kein vergleichbares Handelsvolumen aus der Quelle'}</Muted>
      </View>:null}
      </>:null}
    </Card>
    {section!=='index'?<Watchlist key={section} kind={section} data={server?.watchlist} intervalMinutes={server?.intervalMinutes}/>:<>
    <View style={[s.wrap,{marginTop:2}]}>
      <Choice label="Cockpit" selected={overview} press={()=>setOverview(true)}/>
      <Choice label="Belege und Verlauf" selected={!overview} press={()=>setOverview(false)}/>
    </View>
    {overview?<DeskCockpit desk={desk} brief={brief} serverFresh={onServer}
      stamp={onServer?server.checkedAt:desk.checkedAt} intervalMinutes={server?.intervalMinutes}/>:<>

    <Card style={s.paperCard}>
      <Text accessibilityRole="header" style={s.paperHead}>Gruppenchat · Trading-Desk</Text>
      <Text style={s.paperMuted}>Sechs Rollen · dieselbe Marktprüfung · keine ausgeführten Orders</Text>
      <View style={s.chat}>{brief.roles.map((role,i)=><View key={role.label} style={s.chatRow}>
        <View style={[s.avatar,{backgroundColor:palette[i]}]}><Text style={s.avatarText}>{role.label[0]}</Text></View>
        <View style={s.bubble}>
          <Pressable accessibilityRole="button" accessibilityState={{expanded:active===i}} onPress={()=>setActive(active===i?null:i)} style={s.roleButton}>
            <Text style={[s.role,{color:palette[i]}]}>{role.label} · {role.state}</Text>
            {active===i?<Text style={s.paperCopy}>{role.detail}</Text>:null}
            <Text style={s.paperLink}>{active===i?'Details schließen':'Details anzeigen'}</Text>
          </Pressable>
          {active===i&&role.url?<Pressable accessibilityRole="link" onPress={()=>open(role.url)} style={s.link}>
            <Text style={s.paperLink}>Kursquelle öffnen</Text></Pressable>:null}
          {active===1&&i===1?brief.news.map(n=><Pressable accessibilityRole="link" key={n.url} onPress={()=>open(n.url)} style={s.link}>
            <Text style={s.paperLink}>{n.title}</Text><Text style={s.paperMuted}>{n.source} · {time(n.date)}</Text>
          </Pressable>):null}
        </View>
      </View>)}</View>
    </Card>
    <Card style={s.paperCard}>
      <Text accessibilityRole="header" style={s.paperHead}>Was ist belegt?</Text>
      <Text style={s.paperMuted}>Desk-Einschätzung · keine persönliche Anlageempfehlung</Text>
      <Text accessibilityLabel={'Desk-Urteil: '+desk.verdict} style={s.paperVerdict}>{desk.verdict}</Text>
      {brief.checks.map(c=><View key={c.label} style={s.evidence}>
        <Text style={s.evidenceName}>{c.label}</Text><Text style={s.badge}>{c.state}</Text>
      </View>)}
      <View style={s.wrap}>
        <Pressable accessibilityRole="button" accessibilityState={{expanded:question==='why'}} style={s.question}
          onPress={()=>setQuestion(question==='why'?null:'why')}><Text style={s.paperLink}>Warum dieses Urteil?</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityState={{expanded:question==='risk'}} style={s.question}
          onPress={()=>setQuestion(question==='risk'?null:'risk')}><Text style={s.paperLink}>Welches Risiko?</Text></Pressable>
      </View>
      {question?<Text style={s.paperCopy}>{question==='why'?desk.reason:brief.roles[3].detail}</Text>:null}
    </Card>
    <Card>
      <Text accessibilityRole="header" style={s.name}>Nachkontrolle</Text>
      <Muted>Vergleicht frühere Desk-Urteile mit dem nächsten beobachteten Schlusskurs. Kein Gewinn- oder Verlustnachweis.</Muted>
      {history.length?history.map(h=><View key={h.asOf} style={{paddingVertical:6}}>
        <Text style={{color:T.text,fontWeight:'700'}}>{h.asOf} · {h.verdict}</Text>
        <Muted>{h.review?'Kursänderung bis '+h.review.asOf+': '+(h.review.change>=0?'+':'')+fmt(h.review.change)+' %':
          'Nächster neuer Schlusskurs steht aus.'}</Muted>
      </View>):<Muted style={{marginTop:8}}>Noch keine bestätigte Server-Historie.</Muted>}
    </Card></>}</>}
  </View>;
}
function PriceChart({points}){
  const [width,setWidth]=useState(0), height=74;
  const chart=priceLine(points,width,height);
  if(!Array.isArray(points)||points.length<2)return <Muted>Kein bestätigter Kursverlauf verfügbar.</Muted>;
  return <View style={s.lineChart} onLayout={e=>setWidth(Math.floor(e.nativeEvent.layout.width))}
    accessible accessibilityLabel="Linienverlauf der verfügbaren Schlusskurse">
    {[15,37,59].map(y=><View key={y} style={[s.gridLine,{top:y}]}/>)}
    {chart.slice(1).map((b,i)=>{
      const a=chart[i],dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);
      return <View key={i} style={[s.segment,{width:length,left:(a.x+b.x-length)/2,top:(a.y+b.y)/2,
        transform:[{rotate:Math.atan2(dy,dx)+'rad'}]}]}/>;
    })}
    {chart.length?<View style={[s.endPoint,{top:chart.at(-1).y-3,left:chart.at(-1).x-3}]}/>:null}
  </View>;
}
function Watchlist({kind,data,intervalMinutes}){
  const [query,setQuery]=useState(''),[limit,setLimit]=useState(16),[picked,setPicked]=useState(null);
  const rows=(Array.isArray(data?.rows)?data.rows:[]).slice(0,350).filter(x=>x?.kind===kind&&
    typeof x.isin==='string'&&typeof x.name==='string');
  const needle=query.trim().toLowerCase();
  const matches=rows.filter(x=>x.isin.toLowerCase().includes(needle)||x.name.toLowerCase().includes(needle));
  const result=matches.slice(0,limit);
  const age=Date.now()-Date.parse(data?.checkedAt);
  const stale=!Number.isFinite(age)||age<0||age>=35*60_000;
  const pickedRow=matches.find(row=>row.isin===picked);
  const pickedDesk=watchlistAssetDesk(pickedRow,stale||!!data?.down?.includes(kind));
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
    {pickedDesk?<View style={{marginTop:10}}>
      <Choice label="Zur Watchlist zurück" press={()=>setPicked(null)}/>
      <DeskCockpit desk={pickedDesk} brief={deskBrief(pickedDesk)}
        stamp={data?.checkedAt} serverFresh={!stale&&!data?.down?.includes(kind)} intervalMinutes={intervalMinutes} asset/>
    </View>:null}
    {!pickedDesk?result.map(row=><Pressable accessibilityRole="button" accessibilityState={{selected:row.isin===picked}} key={row.isin} style={s.asset}
      onPress={()=>setPicked(picked===row.isin?null:row.isin)}>
      <Text style={s.name}>{row.name}</Text>
      <Muted>{row.isin} · {Number.isFinite(row.last)?fmt(row.last):'—'} · {row.asOf}{row.time?' '+row.time:''}</Muted>
      <Text style={{color:row.change>0?T.green:row.change<0?T.red:T.muted,fontWeight:'700'}}>
        {Number.isFinite(row.change)?(row.change>0?'+':'')+fmt(row.change)+' % zum Vortag':'Vortagesvergleich fehlt'}
        {stale||row.stale?' · gespeicherter Stand':''}
      </Text>
    </Pressable>):null}
    {!result.length?<Muted style={{marginTop:8}}>{rows.length?'Keine passenden Titel.':'Noch keine bestätigte Server-Watchlist.'}</Muted>:null}
    {!pickedDesk&&matches.length>limit?<Choice label="Mehr Titel anzeigen" press={()=>setLimit(limit+16)} />:null}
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
  wrap:{flexDirection:'row',flexWrap:'wrap',gap:7,marginVertical:10},
  choice:{borderRadius:10,borderWidth:1,borderColor:T.line,minHeight:44,justifyContent:'center',paddingHorizontal:10,backgroundColor:T.surface2},
  input:{minHeight:45,paddingHorizontal:12,borderWidth:1,borderColor:T.line,borderRadius:10,color:T.text,backgroundColor:T.surface2},
  asset:{gap:3,paddingVertical:9,borderBottomWidth:1,borderBottomColor:T.line},
  chart:{backgroundColor:T.bg,borderRadius:12,padding:12,marginTop:6},
  lineChart:{height:74,marginVertical:7,overflow:'hidden'},
  gridLine:{position:'absolute',height:1,right:0,left:0,backgroundColor:T.line},
  segment:{position:'absolute',height:2,backgroundColor:'#A999FF'},
  endPoint:{position:'absolute',width:7,height:7,borderRadius:4,backgroundColor:'#D1C8FF'},
  paperCard:{backgroundColor:paper.surface,borderColor:paper.line},
  paperHead:{fontSize:20,fontWeight:'900',color:paper.ink},
  paperMuted:{color:paper.muted,fontSize:13,lineHeight:20},
  paperCopy:{color:paper.ink,fontSize:14,lineHeight:20},
  paperLink:{fontWeight:'800',color:paper.purple,fontSize:13},
  chat:{gap:10,marginTop:13},
  chatRow:{flexDirection:'row',alignItems:'flex-start',gap:8},
  avatar:{borderRadius:9,width:32,height:32,alignItems:'center',justifyContent:'center',marginTop:3},
  avatarText:{color:'#FFFFFF',fontWeight:'900'},
  bubble:{backgroundColor:'#FFFFFF',borderColor:paper.line,borderWidth:1,borderRadius:13,flex:1,paddingHorizontal:9},
  roleButton:{paddingVertical:8,gap:4,minHeight:44},
  role:{fontSize:14,fontWeight:'900'},
  paperVerdict:{fontSize:25,fontWeight:'900',marginVertical:7,color:paper.ink},
  evidence:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8,minHeight:40,
    borderBottomWidth:1,borderBottomColor:paper.line},
  evidenceName:{color:paper.ink,flex:1,fontWeight:'700'},
  badge:{color:paper.ink,backgroundColor:'#EAE5F7',borderRadius:8,padding:5,fontWeight:'800'},
  question:{minHeight:44,paddingHorizontal:9,justifyContent:'center',borderRadius:10,backgroundColor:'#EAE5F7'},
  link:{minHeight:44,justifyContent:'center',marginTop:4},
  linkText:{color:T.accent,fontWeight:'700'},
});
