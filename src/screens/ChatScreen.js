import React, { useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useData } from '../store/DataContext';
import { useRemote } from '../store/RemoteContext';
import { remoteHistory, routeConversation, suggestions } from '../core/conversation';
import { T } from '../theme';
import { ActionButton, Body, Card, Muted, styles } from '../components/Kit';

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
export default function ChatScreen({ navigation }) {
  const { data, apply, submitCommand } = useData();
  const { connected, request, loading } = useRemote();
  const [text, setText] = useState('');
  const [pending, setPending] = useState(null);
  const [hint, setHint] = useState('');
  const [menu, setMenu] = useState(false);
  const busy = useRef(false), list = useRef(null), input = useRef(null);
  const open = name => navigation.getParent()?.navigate(name);
  const approvals = data.approvals.filter(item => item.status === 'pending').length;
  function save(role, content, scope, extra = {}) {
    apply({type:'CHAT_MESSAGE', id:uid(), role, content, scope, ...extra});
  }
  async function send() {
    if (busy.current) return;
    const turn = routeConversation(text, connected);
    if (turn.action === 'ignore') return;
    if (turn.action === 'hint') { setHint(turn.message); return; }
    setHint('');
    if (turn.action === 'local') {
      const result = submitCommand(turn.message);
      save('user', turn.message, 'local');
      save('assistant', result.message, 'local', {
        agent: turn.agent, status: result.ok ? turn.status : 'Nicht ausgeführt',
        destination: result.ok ? turn.destination : undefined,
      });
      setText('');
      return;
    }
    busy.current = true;
    setText('');
    setPending({id:uid(), role:'user', content:turn.message});
    try {
      const result = await request('/chat', {
        method:'POST', body:{message:turn.message, history:remoteHistory(data.chat)},
      });
      if (typeof result?.answer !== 'string' || !result.answer.trim()) throw new Error('Keine Antwort empfangen.');
      save('user', turn.message, 'remote');
      save('assistant', result.answer, 'remote', {agent:'KI-Assistent', status:'Antwort'});
    } catch {
      save('user', turn.message, 'failed');
      save('assistant', 'Der KI-Server hat nicht geantwortet. Es wurde keine Aktion ausgeführt.', 'failed',
        {agent:'KI-Assistent', status:'Nicht abgeschlossen'});
    } finally { busy.current = false; setPending(null); }
  }
  function clearHistory() {
    if (busy.current) return;
    setMenu(false);
    Alert.alert('Chatverlauf löschen?', 'Nur die Chatnachrichten werden gelöscht. Aufgaben, Notizen und Freigaben bleiben erhalten.', [
      {text:'Abbrechen', style:'cancel'},
      {text:'Löschen', style:'destructive', onPress:() => apply({type:'CLEAR_CHAT'})},
    ]);
  }
  function inject(prompt) {
    setText(prompt); setHint(''); input.current?.focus();
  }
  const visible = pending ? [...data.chat, pending] : data.chat;
  return <SafeAreaView edges={['top']} style={s.screen}>
    <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={s.header}>
        <View style={s.avatar}><Ionicons name="sparkles-outline" color={T.accent} size={23}/></View>
        <View style={s.flex}>
          <Text accessibilityRole="header" style={s.title}>AgentZentrale</Text>
          <Muted>{loading ? 'Verbindung wird geprüft' : connected ? 'Lokal & KI verfügbar' : 'Lokale Agenten bereit'}</Muted>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Chat-Optionen" accessibilityState={{expanded:menu}}
          style={s.icon} onPress={() => setMenu(v => !v)}>
          <Ionicons name="ellipsis-horizontal" size={23} color={T.text}/>
        </Pressable>
      </View>
      {menu ? <View style={s.menu}>
        <ActionButton title="Aktionsverlauf" secondary onPress={() => {setMenu(false); open('Verlauf');}}/>
        <ActionButton title="Einstellungen" secondary onPress={() => {setMenu(false); open('Einstellungen');}}/>
        {visible.length > 0 ? <ActionButton title="Chatverlauf löschen" danger disabled={!!pending} onPress={clearHistory}/> : null}
      </View> : null}
      {approvals > 0 ? <Pressable accessibilityRole="button" style={s.approval} onPress={() => navigation.navigate('Freigaben')}>
        <Ionicons name="shield-checkmark-outline" color={T.accent} size={19}/>
        <Text style={s.approvalText}>{approvals} {approvals === 1 ? 'Aktion wartet auf Freigabe' : 'Aktionen warten auf Freigabe'}</Text>
        <Ionicons name="chevron-forward" color={T.muted} size={17}/>
      </Pressable> : null}
      <ScrollView ref={list} contentContainerStyle={s.list} keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => list.current?.scrollToEnd({animated:false})}>
        {visible.length === 0 ? <View style={s.empty}>
          <Text accessibilityRole="header" style={styles.heading}>Was soll ich für dich tun?</Text>
          <Muted>Aufgaben und Notizen bleiben auf diesem Gerät. Entwürfe mit Außenwirkung landen zuerst unter Freigaben.</Muted>
          <View style={s.chips}>{suggestions.map(({label,prompt}) => <Pressable key={label} accessibilityRole="button"
            style={s.chip} onPress={() => inject(prompt)}><Text style={s.chipText}>{label}</Text></Pressable>)}</View>
          {!connected && !loading ? <ActionButton title="KI-Server einrichten" secondary onPress={() => open('Einstellungen')}/> : null}
        </View> : visible.map(item => <View key={item.id} style={[s.bubble, item.role === 'user' ? s.mine : s.theirs]}>
          <Text style={s.label}>{item.role === 'user' ? 'Du' : item.agent || 'KI-Assistent'}{item.status ? ' · ' + item.status : ''}</Text>
          <Body>{item.content}</Body>
          {item.destination ? <ActionButton secondary title={item.destination + ' öffnen'} style={s.destination}
            onPress={() => navigation.navigate(item.destination)}/> : null}
        </View>)}
        {pending ? <View style={s.working} accessibilityLiveRegion="polite">
          <ActivityIndicator color={T.accent}/><Muted>KI-Assistent antwortet …</Muted>
        </View> : null}
      </ScrollView>
      <View style={s.composer}>
        {hint ? <Card style={s.hint}><Text accessibilityLiveRegion="polite" style={styles.muted}>{hint}</Text></Card> : null}
        <View style={s.composeRow}>
          <TextInput ref={input} accessibilityLabel="Nachricht an die AgentZentrale" style={[styles.input,s.input]}
            placeholder="Nachricht schreiben …" placeholderTextColor={T.muted} multiline maxLength={4000}
            value={text} onChangeText={value => {setText(value); if (hint) setHint('');}}/>
          <Pressable accessibilityRole="button" accessibilityLabel="Nachricht senden"
            accessibilityState={{disabled:!text.trim() || !!pending}} disabled={!text.trim() || !!pending}
            onPress={send} style={[s.send, (!text.trim() || pending) && s.disabled]}>
            <Ionicons name="arrow-up" size={23} color={T.accentText}/>
          </Pressable>
        </View>
        {connected ? <Muted style={s.privacy}>Freie Fragen gehen an deinen KI-Server. Lokale Befehle bleiben hier.</Muted> : null}
      </View>
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

const s = StyleSheet.create({
  screen:{flex:1, backgroundColor:T.bg}, flex:{flex:1},
  header:{paddingHorizontal:15,paddingVertical:9,flexDirection:'row',alignItems:'center',gap:10,borderBottomWidth:1,borderBottomColor:T.line},
  avatar:{height:43,width:43,borderRadius:15,backgroundColor:T.surface2,alignItems:'center',justifyContent:'center'},
  title:{fontSize:21,fontWeight:'900',color:T.text}, icon:{minHeight:48,minWidth:48,alignItems:'center',justifyContent:'center'},
  menu:{paddingHorizontal:15,paddingTop:8,gap:6}, approval:{minHeight:47,marginHorizontal:15,marginTop:8,borderRadius:12,
    backgroundColor:T.surface2,flexDirection:'row',alignItems:'center',gap:8,paddingHorizontal:10},
  approvalText:{flex:1,color:T.text,fontWeight:'700'}, list:{padding:15,gap:10,flexGrow:1},
  empty:{flex:1,justifyContent:'center',gap:12}, chips:{flexDirection:'row',flexWrap:'wrap',gap:8},
  chip:{minHeight:44,justifyContent:'center',backgroundColor:T.surface2,paddingHorizontal:12,borderRadius:18},
  chipText:{color:T.text,fontWeight:'700'}, label:{color:T.accent,fontSize:12,fontWeight:'800',marginBottom:5},
  bubble:{maxWidth:'94%',padding:12,borderColor:T.line,borderWidth:1,borderRadius:16},
  mine:{alignSelf:'flex-end',backgroundColor:T.surface2,borderBottomRightRadius:4},
  theirs:{alignSelf:'flex-start',backgroundColor:T.surface,borderBottomLeftRadius:4},
  destination:{alignSelf:'flex-start',marginTop:8,minHeight:44}, working:{flexDirection:'row',alignItems:'center',gap:8},
  composer:{paddingHorizontal:12,paddingVertical:8,backgroundColor:T.surface,borderTopWidth:1,borderTopColor:T.line},
  composeRow:{flexDirection:'row',gap:8,alignItems:'flex-end'}, input:{flex:1,minWidth:0,maxHeight:120,textAlignVertical:'top'},
  send:{width:50,height:50,borderRadius:16,backgroundColor:T.accent,alignItems:'center',justifyContent:'center'},
  disabled:{opacity:.4}, privacy:{marginTop:3,fontSize:11,lineHeight:16}, hint:{marginBottom:5,padding:8},
});
