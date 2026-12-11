import React,{useEffect,useMemo,useState} from 'react';
import {Linking,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import {DESK_SEATS,deskDecision,deskLight,deskQuestion,priceLine} from '../core/trading-desk-board.js';

const paper={canvas:'#F3F0E7',card:'#FFFEF9',ink:'#171C25',muted:'#525967',rule:'#DCD8CD',accent:'#51419B'};
const bits=['0001000','0001000','0111110','1101011','1111111','0100010'];
const skyline=[21,16,30,39,24,46,36,31,44,21,30,40,33,23,41,20];
const clock=value=>value&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('de-AT',{
  timeZone:'Europe/Vienna',dateStyle:'short',timeStyle:'short'}).format(new Date(value)):'—';
const quote=(v,d=2)=>Number.isFinite(v)?v.toLocaleString('de-AT',{maximumFractionDigits:d}):'—';
const open=url=>{if(typeof url==='string'&&url.startsWith('https://'))void Linking.openURL(url).catch(()=>{});};

export default function DeskCockpit({desk,brief,serverFresh=false,stamp,intervalMinutes,asset=false}){
  const [picked,setPicked]=useState('volume'),[question,setQuestion]=useState(''),[asked,setAsked]=useState(null);
  const [thread,setThread]=useState(false);
  useEffect(()=>{setPicked('volume');setQuestion('');setAsked(null);setThread(false);},[desk.id]);
  const role=DESK_SEATS.find(seat=>seat.id===picked);
  const proof=brief.roles.find(item=>item.label===role.role);
  const selectedOrder=DESK_SEATS.map(seat=>({
    seat,proof:brief.roles.find(person=>person.label===seat.role),
  }));
  const time=clock(stamp);
  const daylight=deskLight(stamp);
  const active=serverFresh&&time!=='—';
  const ask=(value=question,origin='composer')=>{
    const text=value.trim().slice(0,160);
    const answer=deskQuestion(brief,desk,text);
    if(answer){setAsked({text,origin,...answer});setQuestion('');}
  };
  return <View style={s.wrap}>
    <View style={s.hero}>
      <View style={s.lineBetween}>
        <View><Text accessibilityRole="header" style={s.h1}>Trading-Desk</Text>
          <Text style={s.overline}>6 AGENTEN · 1 GRUPPENCHAT</Text></View>
        <View style={s.dots} accessibilityLabel="Sechs Rollen">{DESK_SEATS.map(seat=><View key={seat.id} style={[s.dot,{backgroundColor:seat.color}]}/>)}</View>
      </View>
      <View style={[s.sky,daylight==='day'&&s.day]} accessible accessibilityLabel={active?'Server zuletzt bestätigt: '+time:'Kein bestätigter Serverlauf'}>
        <Text style={[s.skyTitle,daylight==='day'&&s.dayInk]}>{active?'● DESK · SERVER':'○ DESK · KEIN SERVERSTATUS'}</Text>
        <View style={[s.sun,daylight==='day'&&s.yellow]}/>
        <View style={s.skyline}>{skyline.map((h,i)=><View key={i} style={[s.building,{height:h,
          backgroundColor:daylight==='day'?'#617E9A':i%3===0?'#394062':'#252F51'}]}>
          {i%3===0?<View style={[s.window,{top:5,left:3}]}/>:null}
        </View>)}</View>
      </View>
      <Text style={s.small}>{active?'Letzte Prüfung '+time+' (Wien)'+(Number.isFinite(intervalMinutes)?' · alle '+intervalMinutes+' Min.':''):
        time!=='—'?'Letzte gespeicherte Abfrage '+time+' (Wien)':'Noch keine bestätigte laufende Prüfung.'}</Text>
      <Text style={s.small}>Kursdaten nicht live. Die App führt keine Orders aus.</Text>
      <View style={s.seats}>{selectedOrder.map(({seat,proof:info})=><Pressable key={seat.id} accessibilityRole="button"
        accessibilityLabel={'Desk: '+seat.name} accessibilityState={{selected:picked===seat.id}}
        onPress={()=>setPicked(seat.id)} style={[s.seat,picked===seat.id&&{borderColor:seat.color}]}>
        <View style={[s.monitor,{borderColor:seat.color}]}><Robot color={seat.color}/></View>
        <Text style={s.seatName}>{seat.name}</Text>
        <Text numberOfLines={1} style={s.seatState}>{seat.id==='skeptic'?deskDecision(info?.state):info?.state??'Offen'}</Text>
      </Pressable>)}</View>
    </View>
    <View style={s.card}>
      <View style={s.lineBetween}><Text accessibilityRole="header" style={[s.h2,{color:role.color}]}>{role.name} · {desk.name}</Text>
        <View style={s.smallRobot}><Robot color={role.color}/></View></View>
      {picked==='volume'?<>
        <View style={s.lineBetween}><Text style={s.label}>LETZTER KURS · NICHT LIVE</Text><Text style={s.metric}>{quote(desk.last)}</Text></View>
        {asset?<Text style={s.small}>{desk.unit==='stock'?'Tagesstatistik · Schluss-/Referenzstand':'Verzögerte Notierung · kein bestätigter Schlusskurs'}{desk.asOf?' · '+desk.asOf:''}</Text>:
          <DeskLine points={desk.points}/>}
        <Text style={s.metricSmall}>{brief.volume?'Stückvolumen '+brief.volume+'× Basis':Number.isFinite(desk.turnover)?
          'Geldumsatz '+quote(desk.turnover,0)+' EUR':'Keine bestätigte Volumenreihe'}</Text>
        <Text style={s.small}>{proof?.detail}</Text>
      </>:picked==='news'?<>
        <Text style={s.label}>SCHLAGZEILEN · QUELLEN</Text>
        <Text style={s.copy}>{proof?.detail}</Text>
        {brief.news.map(item=><Pressable key={item.url} accessibilityRole="link" onPress={()=>open(item.url)} style={s.article}>
          <Text style={s.link}>{item.title}</Text><Text style={s.small}>{item.source} · {clock(item.date)}</Text></Pressable>)}
      </>:picked==='entry'||picked==='exit'?<>
        <Text style={s.label}>{picked==='entry'?'TREND · KEIN EINSTIEGSAUFTRAG':'NACHKONTROLLE · KEINE ECHTE POSITION'}</Text>
        {!asset?<DeskLine points={desk.points}/>:<Text style={s.small}>Keine bestätigten OHLC-Daten für Kerzen.</Text>}
        <Text style={s.copy}>{picked==='exit'?'Für diesen Desk wurde keine Position eröffnet. ':''}{proof?.detail}</Text>
      </>:picked==='risk'?<>
        <Text style={s.label}>RISIKO · KEINE ANLAGEEMPFEHLUNG</Text><Text style={s.copy}>{proof?.detail}</Text>
      </>:<>
        <Text style={s.label}>SKEPTISCHE KONTROLLE</Text><Text style={s.copy}>{desk.reason}</Text>
      </>}
      {proof?.url?<Pressable accessibilityRole="link" onPress={()=>open(proof.url)} style={s.article}>
        <Text style={s.link}>Originalquelle öffnen</Text></Pressable>:null}
    </View>
    <View style={s.black}>
      <Text style={s.blackLabel}>DESK · ENTSCHEIDUNG</Text>
      <View style={s.flip} accessible accessibilityLabel={'Desk-Urteil: '+deskDecision(desk.verdict)}>
        {deskDecision(desk.verdict).toUpperCase().split('').map((letter,i)=><Text key={i} style={s.letter}>{letter}</Text>)}
      </View>
      <Text style={s.blackCopy}>{desk.reason}</Text>
      <View style={s.quick}>{['Warum jetzt?','Risiko?'].map(label=><Pressable key={label} accessibilityRole="button"
        accessibilityLabel={label} onPress={()=>ask(label,'board')} style={s.note}><Text style={s.noteText}>?  {label}</Text></Pressable>)}</View>
      {asked?.origin==='board'?<View style={s.answer} accessibilityLiveRegion="polite">
        <Text style={s.label}>{asked.role.toUpperCase()} · {asked.text}</Text><Text style={s.copy}>{asked.answer}</Text>
      </View>:null}
    </View>
    <View style={s.card}>
      <View style={s.lineBetween}><Text accessibilityRole="header" style={s.h2}>Gruppenchat · Trading-Desk</Text></View>
      <Text style={s.small}>Protokoll der sechs Rollen · Antworten aus diesem Bericht.</Text>
      <Pressable onPress={()=>setThread(!thread)} accessibilityRole="button" accessibilityState={{expanded:thread}} style={s.article}>
        <Text style={s.link}>{thread?'Protokoll einklappen':'Alle sechs Meldungen anzeigen'}</Text>
      </Pressable>
      {thread?selectedOrder.map(({seat,proof:info})=><View key={seat.id} style={s.chat}>
        <View style={[s.chatAvatar,{backgroundColor:seat.color}]}><Robot color="#FFFFFF"/></View>
        <View style={s.message}><Text style={[s.label,{color:seat.color}]}>{seat.name.toUpperCase()}</Text>
          <Text style={s.copy}>{info?.detail??'Keine bestätigten Daten.'}</Text></View>
      </View>):null}
      <View style={s.composer}>
        <TextInput value={question} onChangeText={v=>setQuestion(v.slice(0,160))} onSubmitEditing={()=>ask()}
          accessibilityLabel="Frage an den Trading-Desk" placeholder="Nachricht an #trading-desk" placeholderTextColor={paper.muted}
          returnKeyType="send" style={s.input}/>
        <Pressable disabled={!question.trim()} accessibilityRole="button" accessibilityLabel="Frage an den Trading-Desk senden"
          accessibilityState={{disabled:!question.trim()}} onPress={()=>ask()} style={s.send}><Text style={s.link}>↑</Text></Pressable>
      </View>
      {asked?.origin==='composer'?<View style={s.answer} accessibilityLiveRegion="polite"><Text style={s.label}>{asked.role.toUpperCase()} · {asked.text}</Text>
        <Text style={s.copy}>{asked.answer}</Text></View>:null}
    </View>
  </View>;
}
function Robot({color}){
  return <View accessible={false}>{bits.map((row,i)=><View key={i} style={{flexDirection:'row'}}>
    {row.split('').map((pixel,j)=><View key={j} style={{width:3,height:3,backgroundColor:pixel==='1'?color:'transparent'}}/>)}
  </View>)}</View>;
}
function DeskLine({points}){
  const [width,setWidth]=useState(0);
  const line=useMemo(()=>priceLine(points,width,76),[points,width]);
  if(!Array.isArray(points)||points.length<2)return <Text style={s.small}>Keine bestätigte Kursreihe.</Text>;
  return <View accessible accessibilityLabel="Linienverlauf der verfügbaren Schlusskurse"
    onLayout={e=>setWidth(Math.floor(e.nativeEvent.layout.width))} style={s.lineChart}>
    {[20,40,60].map(top=><View key={top} style={[s.axis,{top}]}/>)}
    {line.slice(1).map((b,i)=>{const a=line[i],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
      return <View key={i} style={[s.segment,{width:len,left:(a.x+b.x-len)/2,top:(a.y+b.y)/2,
          transform:[{rotate:Math.atan2(dy,dx)+'rad'}]}]}/>;})}
  </View>;
}
const s=StyleSheet.create({
  wrap:{gap:10,marginBottom:10},
  hero:{backgroundColor:paper.canvas,borderRadius:18,padding:13,gap:6},
  card:{backgroundColor:paper.card,borderColor:paper.rule,borderWidth:1,borderRadius:17,padding:13,gap:7},
  lineBetween:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:4},
  h1:{fontWeight:'900',color:paper.ink,fontSize:23},
  h2:{fontWeight:'900',color:paper.ink,fontSize:17,flexShrink:1},
  overline:{color:paper.muted,fontWeight:'800',fontSize:10,letterSpacing:1,marginTop:3},
  dots:{flexDirection:'row',gap:4},
  dot:{width:7,height:7,borderRadius:7},
  sky:{height:86,borderRadius:9,backgroundColor:'#1B2546',overflow:'hidden'},
  day:{backgroundColor:'#C0DDF1'},
  skyTitle:{fontSize:10,fontWeight:'900',letterSpacing:1,color:'#D6E4FF',margin:8,zIndex:1},
  dayInk:{color:'#23344F'},
  sun:{position:'absolute',top:19,right:32,width:19,height:19,borderRadius:19,backgroundColor:'#EFE9C5'},
  yellow:{backgroundColor:'#F7C450'},
  skyline:{position:'absolute',bottom:0,left:1,right:1,flexDirection:'row',alignItems:'flex-end',gap:2},
  building:{flex:1,borderTopLeftRadius:2,borderTopRightRadius:2},
  window:{width:3,height:4,backgroundColor:'#F3D28C',position:'absolute'},
  small:{color:paper.muted,fontSize:12,lineHeight:17},
  seats:{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between',gap:5,marginTop:5},
  seat:{width:'31.8%',minHeight:69,paddingVertical:5,alignItems:'center',justifyContent:'center',gap:3,
    borderRadius:9,backgroundColor:'#FFFFFF',borderWidth:1,borderColor:paper.rule},
  seatName:{fontWeight:'900',fontSize:12,color:paper.ink,textAlign:'center'},
  seatState:{fontSize:10,color:paper.muted,textAlign:'center'},
  monitor:{borderWidth:2,borderRadius:4,paddingVertical:3,paddingHorizontal:7,backgroundColor:'#171F2E'},
  label:{color:paper.muted,fontSize:10,fontWeight:'900',letterSpacing:.6},
  metric:{fontSize:21,fontWeight:'900',color:paper.ink},
  metricSmall:{fontSize:16,fontWeight:'800',color:paper.ink},
  copy:{fontSize:14,lineHeight:21,color:paper.ink},
  link:{fontSize:14,fontWeight:'800',color:paper.accent},
  article:{minHeight:44,justifyContent:'center',borderBottomWidth:1,borderBottomColor:paper.rule},
  smallRobot:{marginLeft:4},
  black:{backgroundColor:'#191C25',borderRadius:17,padding:13,gap:8},
  blackLabel:{color:'#C9C6D9',fontSize:10,fontWeight:'900',letterSpacing:1},
  blackCopy:{color:'#F4F2FB',fontSize:13,lineHeight:20},
  flip:{flexDirection:'row',flexWrap:'wrap',gap:3},
  letter:{minWidth:19,paddingHorizontal:4,paddingVertical:6,borderRadius:3,color:'#F8F6FF',
    backgroundColor:'#333541',textAlign:'center',fontSize:17,fontWeight:'900'},
  quick:{flexDirection:'row',flexWrap:'wrap',gap:7},
  note:{minHeight:44,justifyContent:'center',paddingHorizontal:10,backgroundColor:'#FAE78D',borderRadius:4},
  noteText:{fontWeight:'900',color:'#272013'},
  answer:{backgroundColor:paper.canvas,padding:8,borderRadius:8,gap:3},
  chat:{flexDirection:'row',gap:7,alignItems:'flex-start'},
  chatAvatar:{padding:4,borderRadius:5,marginTop:4},
  message:{flex:1,backgroundColor:paper.canvas,borderRadius:8,padding:7,gap:3},
  composer:{flexDirection:'row',backgroundColor:paper.canvas,borderRadius:7,borderWidth:1,borderColor:paper.rule},
  input:{flex:1,minHeight:44,color:paper.ink,paddingHorizontal:8,fontSize:14},
  send:{minWidth:44,minHeight:44,justifyContent:'center',alignItems:'center'},
  lineChart:{height:76,overflow:'hidden'},
  axis:{position:'absolute',height:1,left:0,right:0,backgroundColor:paper.rule},
  segment:{position:'absolute',height:2,backgroundColor:'#292347'},
});
