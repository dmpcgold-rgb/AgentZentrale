import React, { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MARKET_FEEDS, NEWS_FEEDS, newsLink } from '../core/market.js';
import { ActionButton, Body, Card, Heading, Muted, styles } from '../components/Kit';
import { savedMarket, updateMarket } from '../store/marketStore.js';
import { marketAlertsEnabled, setMarketAlerts } from '../store/marketBackground.js';
import { T } from '../theme.js';
import TradingDeskPanel from './TradingDeskPanel.js';
import DeskV2Panel from './DeskV2Panel.js';
import {useRemote} from '../store/RemoteContext.js';

const precision={index:2,points:2,usd:2,bps:2,fx:4};
const fmt=(n,d=2)=>Number.isFinite(n)?Number(n).toLocaleString('de-AT',{minimumFractionDigits:d,maximumFractionDigits:d}):'–';
const day=s=>typeof s==='string'&&s.length>=10?s.slice(8,10)+'.'+s.slice(5,7)+'.'+s.slice(0,4):'unbekannt';
const units={index:'',points:' Pkt.',usd:' USD',bps:' %',fx:' USD/EUR'};
const change=(v,unit)=>Number.isFinite(v)?(v>0?'+':'')+fmt(v,unit==='bps'?0:2)+(unit==='bps'?' BP':' %'):'–';
const color=v=>v<0?T.red:v>0?T.green:T.muted;
const timestamp=s=>s?new Date(s).toLocaleString('de-AT',{timeZone:'Europe/Vienna',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'–';
const open=url=>{if(url)Linking.openURL(url).catch(()=>Alert.alert('Link nicht geöffnet','Der Browser konnte den Quellenlink nicht öffnen.'));};
function Sparkline({values=[]}){
  const valid=values.filter(Number.isFinite);
  if(valid.length<3)return null;
  const min=Math.min(...valid),max=Math.max(...valid),range=Math.max(max-min,0.000001);
  return <View style={s.spark} accessible accessibilityLabel="Verlauf der letzten verfügbaren Schlusswerte">
    {valid.map((value,i)=><View key={i} style={{flex:1,height:8+38*(value-min)/range,
      backgroundColor:i===valid.length-1?T.accent:'#526682',borderRadius:3}} />)}
  </View>;
}
function Quote({row,feed,offline}){
  const age=Math.floor((Date.now()-Date.parse(row.asOf))/86400000);
  return <Card>
    <View style={s.between}>
      <View style={{flex:1}}><Text style={styles.itemTitle}>{feed.name}</Text><Muted>{feed.region} · {day(row.asOf)}</Muted></View>
      <Text style={s.value}>{fmt(row.last,precision[feed.unit])}{units[feed.unit]}</Text>
    </View>
    <View style={s.metricRow}>
      {[['1 Tag',row.day1],['5 Tage',row.day5],['20 Tage',row.day20]].map(([label,v])=><View key={label} style={s.metric}>
        <Muted>{label}</Muted><Text style={{color:color(v),fontWeight:'800'}}>{change(v,feed.unit)}</Text>
      </View>)}
    </View>
    <Sparkline values={row.points} />
    <View style={s.between}>
      <Muted style={{flex:1}}>{offline?'Gespeichert · Quelle derzeit nicht erreichbar':age>=4?'Älterer Stand · Feiertage möglich':row.trend?'20-Tage-Trend: '+row.trend:'Schluss-/Referenzwert'}</Muted>
      <Pressable onPress={()=>open(feed.source)} accessibilityRole="link" accessibilityLabel={'Quelle öffnen: '+feed.name}
        style={s.link}><Text style={s.linkText}>Quelle</Text></Pressable>
    </View>
  </Card>;
}
export default function MarketScreen({route}){
  const remote=useRemote();
  const [server,setServer]=useState(null);
  const [tab,setTab]=useState(route.params?.view==='news'?'news':'market'),[report,setReport]=useState(null),
    [loading,setLoading]=useState(true),[alerts,setAlerts]=useState(false),[saving,setSaving]=useState(false),
    [notice,setNotice]=useState(''),[expanded,setExpanded]=useState(false),[showPrefs,setShowPrefs]=useState(false);
  const alive=useRef(false);
  async function refresh(force=false){
    if(alive.current)setLoading(true);
    try{
      const result=await updateMarket({force});
      if(alive.current){setReport(result);setNotice('');}
    }catch{
      if(alive.current)setNotice('Aktualisierung nicht möglich. Gespeicherte Daten bleiben sichtbar.');
    }finally{if(alive.current)setLoading(false);}
  }
  useEffect(()=>{
    alive.current=true;
    savedMarket().then(r=>{if(r&&alive.current)setReport(r);});
    marketAlertsEnabled().then(v=>{if(alive.current)setAlerts(v);});
    void refresh();
    return ()=>{alive.current=false;};
  },[]);
  useEffect(()=>{
    if(tab!=='desk'||!remote.connected){setServer(null);return;}
    let current=true;
    async function readDesk(){
      try{
        const result=await remote.request('/market/desk',{timeoutMs:4500});
        if(current)setServer(Number.isFinite(Date.parse(result?.checkedAt))&&Array.isArray(result?.desks)
          && Array.isArray(result?.history)?result:null);
      }catch{if(current)setServer(null);}
    }
    void readDesk();
    const timer=setInterval(readDesk,60_000);
    return ()=>{current=false;clearInterval(timer);};
  },[tab,remote.config]);
  async function toggle(){
    setSaving(true);
    try{const result=await setMarketAlerts(!alerts);if(alive.current)setAlerts(result);}
    catch(e){if(alive.current)Alert.alert('Warnungen nicht geändert',e.message||'Die Einstellung war nicht verfügbar.');}
    finally{if(alive.current)setSaving(false);}
  }
  const offline=report?.unavailable??[];
  const news=report?.news??[], marketRows=report?.rows??[];
  const availableCount=tab==='market'?marketRows.length:news.length;
  const shortCount=tab==='market'?4:6;
  return <ScrollView contentContainerStyle={styles.page}>
    <Heading subtitle="Öffentliche Daten · kein Handel">Markt und Welt</Heading>
    {tab!=='desk'?<Muted style={{marginBottom:10}}>Kurse sind Schluss- oder Referenzwerte, keine Live-Notierungen. Das Gerät fragt die öffentlichen Quellen direkt ab.</Muted>:null}
    <View style={s.tabs}>
      {[['market','Märkte'],['desk','Trading-Desk'],['news','Weltnachrichten']].map(([key,title])=><Pressable key={key} accessibilityRole="tab" accessibilityLabel={title}
        accessibilityState={{selected:tab===key}} onPress={()=>{setTab(key);setExpanded(false);}} style={[s.tab,tab===key&&s.active]}>
        <Text style={{color:tab===key?T.accent:T.text,fontWeight:'800',textAlign:'center'}}>{title}</Text>
      </Pressable>)}
    </View>
    {tab!=='desk'?<><View style={[s.between,{marginBottom:12}]}>
      <Muted style={{flex:1}}>{loading?'Daten werden geprüft …':'Letzte Abfrage: '+timestamp(report?.checkedAt)+' (Wien)'}</Muted>
      <ActionButton title="Aktualisieren" icon="refresh-outline" disabled={loading} secondary onPress={()=>void refresh(true)} />
    </View>
    {notice?<Card><Body>{notice}</Body></Card>:null}
    {offline.length?<Muted style={{marginBottom:9}}>{offline.length} Quellen/Datensätze nicht erreichbar oder unvollständig. Alte Werte sind als gespeichert markiert.</Muted>:null}</>:null}
    {tab==='desk'?<DeskV2Panel legacy={<TradingDeskPanel report={report} server={server}/>}/>:<>
    <Text accessibilityRole="header" style={[styles.itemTitle,{marginBottom:8}]}>{tab==='market'?'Kursüberblick':'Aktuelle Meldungen'}</Text>
    {tab==='market'?(marketRows.length?marketRows.slice(0,expanded?marketRows.length:shortCount).map(row=>{
      const feed=MARKET_FEEDS.find(f=>f.id===row.id);
      return feed?<Quote key={row.id} row={row} feed={feed} offline={offline.includes(row.id)}/>:null;
    }):!loading&&<Card><Body>Keine Kursstände verfügbar. Prüfe deine Internetverbindung.</Body></Card>):
    (news.length?news.slice(0,expanded?news.length:shortCount).map(article=>{
      const feed=NEWS_FEEDS.find(f=>f.id===article.feed);
      const link=feed&&newsLink(article.link,feed);
      return link?<Pressable accessibilityRole="link" onPress={()=>open(link)} key={article.link}>
        <Card><Text style={styles.itemTitle}>{article.title}</Text>
          <Muted>{feed.name} · {feed.kind} · {timestamp(article.date)}{offline.includes(article.feed)?' · gespeichert':''}</Muted>
        </Card>
      </Pressable>:null;
    }):!loading&&<Card><Body>Keine aktuellen Meldungen verfügbar.</Body></Card>)}
    {availableCount>shortCount?<ActionButton secondary
      title={expanded?'Weniger anzeigen':tab==='market'?'Weitere Marktindikatoren':'Weitere Meldungen'}
      onPress={()=>setExpanded(!expanded)} style={{marginBottom:12}}/>:null}
    </>}
    {tab!=='desk'?<Card>
      <ActionButton title={alerts?'Warnungen · an':'Warnungen · aus'} icon="notifications-outline" secondary onPress={()=>setShowPrefs(!showPrefs)}/>
      {showPrefs?<View><Muted style={{marginVertical:8}}>Optional: starke Marktbewegungen und offizielle Zinsbeschlüsse. Android prüft im Hintergrund nach seinen Akku- und Netzregeln. Keine Meldungen zwischen 22 und 7 Uhr.</Muted>
      <ActionButton title={alerts?'Hintergrundwarnungen ausschalten':'Hintergrundwarnungen einschalten'} secondary
        icon={alerts?'notifications-off-outline':'notifications-outline'} disabled={saving} onPress={()=>void toggle()}/>
      </View>:null}
    </Card>:null}
    <Muted>Auswahl großer Indizes und öffentlicher Quellen. Kein vollständiger Scan aller Einzelaktien, keine Anlageempfehlung.</Muted>
  </ScrollView>;
}
const s=StyleSheet.create({
  between:{flexDirection:'row',alignItems:'center',gap:10,justifyContent:'space-between',flexWrap:'wrap'},
  value:{color:T.text,fontSize:19,fontWeight:'900'},
  tabs:{flexDirection:'row',gap:8,marginBottom:12},
  tab:{flex:1,alignItems:'center',justifyContent:'center',minHeight:46,padding:4,backgroundColor:T.surface2,borderWidth:1,borderColor:T.line,borderRadius:12},
  active:{borderColor:T.accent},
  metricRow:{flexDirection:'row',flexWrap:'wrap',gap:7,marginVertical:10},
  metric:{flexGrow:1,flexBasis:73,padding:7,borderRadius:8,backgroundColor:T.surface2},
  spark:{height:50,flexDirection:'row',alignItems:'flex-end',gap:3,marginBottom:7},
  link:{minHeight:44,justifyContent:'center',paddingHorizontal:6},linkText:{color:T.accent,fontWeight:'700'},
});
