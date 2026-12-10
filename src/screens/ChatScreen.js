import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Keyboard, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useData } from '../store/DataContext';
import { useRemote } from '../store/RemoteContext';
import { inspectCapabilities, readGithubPreview, remoteHistory, routeConversation, suggestions } from '../core/conversation';
import { T } from '../theme';
import { browseGithubRoot, searchGithubProjects } from '../core/github-projects';
import { fetchStockClose, formatStockClose, STOCK_SOURCE } from '../core/stock-quote';
import { inspectWorkspace } from '../core/local-workspace';
import { ActionButton, Body, Card, Muted, styles } from '../components/Kit';

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
export default function ChatScreen({ navigation }) {
  const { data, apply, submitCommand, canSave, storageError } = useData();
  const { connected, request, loading } = useRemote();
  const [text, setText] = useState('');
  const [pending, setPending] = useState(null);
  const [hint, setHint] = useState('');
  const [menu, setMenu] = useState(false);
  const [filePreview, setFilePreview] = useState(null);
  const [projectView, setProjectView] = useState(null);
  const [workspaceIntent, setWorkspaceIntent] = useState(null);
  const workspace = workspaceIntent ? inspectWorkspace(workspaceIntent,data) : null;
  const draft = useRef('');
  const busy = useRef(false), list = useRef(null), input = useRef(null);
  const anchorFrame = useRef(null);
  function showLatest() {
    if (anchorFrame.current !== null) cancelAnimationFrame(anchorFrame.current);
    anchorFrame.current = requestAnimationFrame(() => {
      anchorFrame.current = null;
      list.current?.scrollToEnd({animated:false});
    });
  }
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => {
      if (input.current?.isFocused()) showLatest();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      if (navigation.isFocused() && input.current?.isFocused()) showLatest();
    });
    return () => {
      show.remove(); hide.remove();
      if (anchorFrame.current !== null) cancelAnimationFrame(anchorFrame.current);
    };
  },[navigation]);
  const open = name => navigation.getParent()?.navigate(name);
  const approvals = data.approvals.filter(item => item.status === 'pending').length;
  function save(role, content, scope, extra = {}) {
    apply({type:'CHAT_MESSAGE', id:uid(), role, content, scope, ...extra});
  }
  function changeDraft(value) { draft.current = value; setText(value); }
  async function send() {
    if (busy.current) return;
    const turn = routeConversation(draft.current, connected, data.chat);
    if (turn.action === 'ignore') return;
    if (turn.action === 'market') {
      changeDraft('');setHint('');
      navigation.getParent()?.navigate('Markt',{view:turn.view});
      return;
    }
    if (turn.action === 'hint') { setHint(turn.message); return; }
    setHint('');
    setFilePreview(null);
    setProjectView(null);
    setWorkspaceIntent(null);
    changeDraft('');
    if (turn.action === 'stock-guide') {
      save('user',turn.message,'local');
      save('assistant',turn.answer,'local',{agent:'Markt-Agent',status:turn.status});
      return;
    }
    if (turn.action === 'stock-quote') {
      busy.current=true;
      save('user',turn.message,'local');
      setPending({id:uid(),tool:true,activity:'NVIDIA-Kurs wird bei der Wiener Börse abgerufen …'});
      try {
        const value=await fetchStockClose();
        save('assistant',formatStockClose(value),'local',
          {agent:'Markt-Agent',status:'Schlusskurs',destination:'Aktienkurs'});
      } catch {
        save('assistant','Der NVIDIA-Schlusskurs war bei der Wiener Börse gerade nicht verlässlich abrufbar. Ich zeige deshalb keine Schätzung.','local',
          {agent:'Markt-Agent',status:'Kurs nicht verfügbar',destination:'Aktienkurs'});
      } finally { busy.current=false; setPending(null); }
      return;
    }
    if (turn.action === 'fact' || turn.action === 'github-guide') {
      save('user', turn.message, 'local');
      save('assistant', turn.answer, 'local', turn.action === 'fact' ? {agent:turn.agent}
        : {agent:'GitHub', status:'Ziel fehlt', destination:'GitHub'});
      return;
    }
    if (turn.action === 'workspace') {
      setWorkspaceIntent(turn);
      return;
    }
    if (turn.action === 'local') {
      const result = submitCommand(turn.message);
      save('user', turn.message, 'local');
      save('assistant', result.message, 'local', {
        agent: turn.agent, status: result.ok ? turn.status : 'Nicht ausgeführt',
        destination: result.ok ? turn.destination : undefined,
      });
      return;
    }
    if (turn.action === 'tool') return readTool(turn, true);
    busy.current = true;
    setPending({id:uid(), role:'user', content:turn.message, tool:false, activity:'KI-Assistent antwortet …'});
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
  async function readTool(turn, logInput = false) {
    if (busy.current) return;
    busy.current = true;
    setPending({id:uid(), tool:true,
      activity: turn.tool === 'capabilities' ? 'Fähigkeiten werden geprüft …'
        : turn.tool === 'github-file' ? 'GitHub-Datei wird gelesen …' : 'GitHub-Projekte werden geprüft …'});
    // Both command and summary are local-scope: no provider output reaches the KI.
    if (logInput) save('user', turn.message, 'local');
    try {
      if (turn.tool === 'capabilities') {
        const result = await inspectCapabilities(turn.connected, request);
        save('assistant', result.text, 'local', {
          agent:'Fähigkeiten', status: result.verified ? 'Gateway geprüft' : 'Lokaler Status',
        });
      } else if (turn.tool === 'github-project' || turn.tool === 'github-root') {
        const view = await (turn.tool === 'github-project' ? searchGithubProjects(turn, request) : browseGithubRoot(turn, request));
        setProjectView(view);
        setFilePreview(null);
      } else if (turn.tool === 'github-file') {
        const result = await readGithubPreview(turn, request);
        setFilePreview(result);
        save('assistant', 'Datei gelesen: ' + result.name + ' · Stand ' + result.sha + '. Die Vorschau wird nicht gespeichert und nicht an die KI gesendet.',
          'local', {agent:'GitHub', status:'Gelesen'});
      }
    } catch {
      save('assistant', turn.tool === 'github-file' ? 'Datei nicht gelesen. Prüfe Server, Dateipfad und Freigabe.' : 'GitHub-Projekt nicht abrufbar. Prüfe, ob der Server erreichbar und das Konto freigegeben ist.',
        'local', {agent:'GitHub', status:'Nicht abgeschlossen'});
    } finally { busy.current = false; setPending(null); }
  }
  function changeTask(item) {
    if (!canSave) return;
    apply({type:'SET_TASK_DONE_FROM_CHAT', id:item.id, expectedTitle:item.text, expectedDone:item.expectedDone, done:item.done});
    setWorkspaceIntent(null);
  }
  function clearHistory() {
    if (busy.current) return;
    setMenu(false);
    setFilePreview(null);
    setProjectView(null);
    setWorkspaceIntent(null);
    Alert.alert('Chatverlauf löschen?', 'Nur die Chatnachrichten werden gelöscht. Aufgaben, Notizen und Freigaben bleiben erhalten.', [
      {text:'Abbrechen', style:'cancel'},
      {text:'Löschen', style:'destructive', onPress:() => apply({type:'CLEAR_CHAT'})},
    ]);
  }
  function inject(prompt) {
    changeDraft(prompt); setHint(''); input.current?.focus();
  }
  const visible = pending && !pending.tool ? [...data.chat, pending] : data.chat;
  return <SafeAreaView edges={['top']} style={s.screen}>
    <KeyboardAvoidingView style={s.flex} behavior="padding">
      <View style={s.header}>
        <View style={s.avatar}><Ionicons name="sparkles-outline" color={T.accent} size={23}/></View>
        <View style={s.flex}>
          <Text accessibilityRole="header" style={s.title}>AgentZentrale</Text>
          <Muted>{loading ? 'Einstellungen werden geladen' : connected ? 'Gateway gespeichert' : 'Lokale Funktionen bereit'}</Muted>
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
      {storageError ? <View style={s.storageWarning}><Muted>{storageError}</Muted></View> : null}
      {approvals > 0 ? <Pressable accessibilityRole="button" style={s.approval} onPress={() => navigation.navigate('Freigaben')}>
        <Ionicons name="shield-checkmark-outline" color={T.accent} size={19}/>
        <Text style={s.approvalText}>{approvals} {approvals === 1 ? 'Aktion wartet auf Freigabe' : 'Aktionen warten auf Freigabe'}</Text>
        <Ionicons name="chevron-forward" color={T.muted} size={17}/>
      </Pressable> : null}
      <ScrollView ref={list} contentContainerStyle={s.list} keyboardShouldPersistTaps="handled"
        onLayout={() => { if (input.current?.isFocused()) showLatest(); }}
        onContentSizeChange={showLatest}>
        {visible.length === 0 && !workspace ? <View style={s.empty}>
          <Text accessibilityRole="header" style={styles.heading}>Was soll ich für dich tun?</Text>
          <Muted>Aufgaben und Notizen bleiben auf diesem Gerät. Entwürfe mit Außenwirkung landen zuerst unter Freigaben.</Muted>
          <View style={s.chips}>{suggestions.map(({label,prompt}) => <Pressable key={label} accessibilityRole="button"
            style={s.chip} onPress={() => inject(prompt)}><Text style={s.chipText}>{label}</Text></Pressable>)}</View>
          {!connected && !loading ? <ActionButton title="KI-Server einrichten" secondary onPress={() => open('Einstellungen')}/> : null}
        </View> : visible.map(item => <View key={item.id} style={[s.bubble, item.role === 'user' ? s.mine : s.theirs]}>
          <Text style={s.label}>{item.role === 'user' ? 'Du' : item.agent || 'KI-Assistent'}{item.status ? ' · ' + item.status : ''}</Text>
          <Body>{item.content}</Body>
          {item.destination ? <ActionButton secondary title={item.destination === 'Aktienkurs'
            ? 'Wiener Börse öffnen' : item.destination + ' öffnen'} style={s.destination}
            onPress={() => item.destination === 'Aktienkurs'
              ? Linking.openURL(STOCK_SOURCE).catch(() => setHint('Die Kursseite konnte nicht geöffnet werden.'))
              : item.destination === 'GitHub' ? open('GitHub') : navigation.navigate(item.destination)}/> : null}
        </View>)}
        {workspace ? <Card style={s.preview}>
          <Text accessibilityRole="header" style={styles.itemTitle}>{workspace.title}</Text>
          <Muted accessibilityLiveRegion="polite">{workspace.count === 0 ? workspace.empty
            : workspace.confirm ? 'Wähle die Aufgabe, die du ändern möchtest.' : 'Nur auf diesem Gerät · ' + workspace.count}</Muted>
          {workspace.entries.map(item => workspace.confirm ?
            <View key={item.id} style={s.workspaceEntry}>
              <Text style={styles.itemTitle}>{item.text}</Text>
              {item.createdAt && Number.isFinite(Date.parse(item.createdAt)) ?
                <Muted>{new Date(item.createdAt).toLocaleDateString('de-AT')}</Muted> : null}
              <ActionButton title={item.done ? 'Als erledigt markieren' : 'Wieder öffnen'}
                accessibilityLabel={(item.done ? 'Als erledigt markieren: ' : 'Wieder öffnen: ') + item.text}
                secondary disabled={!canSave} onPress={() => changeTask(item)}/>
            </View> : <View key={item.id} style={s.workspaceEntry}>
              <Text selectable style={s.workspaceText}>{item.text}</Text>
              {item.done !== undefined ? <Muted>{item.done ? 'Erledigt' : 'Offen'}</Muted> : null}
            </View>)}
          {workspace.count > workspace.entries.length ? <Muted>Die ersten {workspace.entries.length} von {workspace.count} Treffern.</Muted> : null}
          {workspace.destination ? <ActionButton title="Aufgaben öffnen" secondary onPress={() => navigation.navigate(workspace.destination)}/> : null}
          <ActionButton title="Ergebnis schließen" secondary onPress={() => setWorkspaceIntent(null)}/>
        </Card> : null}
        {projectView ? <Card style={s.preview}>
          <Text accessibilityRole="header" style={styles.itemTitle}>{projectView.kind === 'root'
            ? projectView.owner+'/'+projectView.repo : 'GitHub-Projekte'}</Text>
          <Muted>Nur lesen · nichts wird an die KI weitergegeben</Muted>
          {projectView.unavailable ? <Muted>Nicht alle freigegebenen Konten waren erreichbar.</Muted> : null}
          {projectView.entries.length === 0 ? <Muted>{projectView.kind === 'root' ? 'Keine passenden Einträge im Hauptordner.' :
            'Kein Treffer in den abrufbaren öffentlichen Projektlisten. Für ein privates Projekt kannst du Konto/Repository angeben.'}</Muted> : null}
          {projectView.kind === 'projects' ? projectView.entries.map(item => <View key={item.owner+'/'+item.repo} style={s.workspaceEntry}>
            <Text style={styles.itemTitle}>{item.repo}</Text>
            <Muted>{item.owner}{item.branch ? ' · '+item.branch : ''}</Muted>
            <ActionButton title="Dateien anzeigen" accessibilityLabel={'Dateien anzeigen: '+item.owner+'/'+item.repo} secondary disabled={!!pending}
              onPress={() => readTool({tool:'github-root',owner:item.owner,repo:item.repo})}/>
          </View>) : projectView.entries.map(item => item.type === 'dir'
            ? <Muted key={item.name}>Ordner: {item.name}</Muted>
            : <ActionButton key={item.name} title={item.name+' lesen'} secondary disabled={!!pending}
              onPress={() => readTool({tool:'github-file',owner:projectView.owner,repo:projectView.repo,path:item.name})}/>)}
          {projectView.total > projectView.entries.length ? <Muted>Zeigt {projectView.entries.length} von {projectView.total} Einträgen.</Muted> : null}
          <ActionButton title="GitHub-Ergebnis schließen" secondary disabled={!!pending} onPress={() => setProjectView(null)}/>
        </Card> : null}
        {filePreview ? <Card style={s.preview}>
          <Text style={s.label}>GitHub · Dateivorschau (nur lesen)</Text>
          <Muted>{filePreview.name} · Stand {filePreview.sha}</Muted>
          <Text selectable style={s.fileText}>{filePreview.text || '(leere Datei)'}</Text>
          {filePreview.truncated ? <Muted>Vorschau begrenzt auf 3.600 Zeichen.</Muted> : null}
          <ActionButton title="Vorschau schließen" secondary onPress={() => setFilePreview(null)}/>
        </Card> : null}
        {pending ? <View style={s.working} accessibilityLiveRegion="polite">
          <ActivityIndicator color={T.accent}/><Muted>{pending.activity}</Muted>
        </View> : null}
      </ScrollView>
      <View style={s.composer}>
        {hint ? <Card style={s.hint}><Text accessibilityLiveRegion="polite" style={styles.muted}>{hint}</Text></Card> : null}
        <View style={s.composeRow}>
          <TextInput ref={input} accessibilityLabel="Nachricht an die AgentZentrale" style={[styles.input,s.input]}
            placeholder="Nachricht schreiben …" placeholderTextColor={T.muted} multiline maxLength={4000}
            returnKeyType="send" submitBehavior="blurAndSubmit" onSubmitEditing={send} onFocus={showLatest}
            value={text} onChangeText={value => {changeDraft(value); if (hint) setHint('');}}/>
          <Pressable accessibilityRole="button" accessibilityLabel="Nachricht senden"
            accessibilityState={{disabled:!text.trim() || !!pending}} disabled={!text.trim() || !!pending}
            onPress={send} style={[s.send, (!text.trim() || pending) && s.disabled]}>
            <Ionicons name="arrow-up" size={23} color={T.accentText}/>
          </Pressable>
        </View>
        {connected ? <Muted style={s.privacy}>Freie Fragen gehen an den KI-Server. GitHub-Vorschauen bleiben außerhalb des KI-Verlaufs.</Muted> : null}
      </View>
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

const s = StyleSheet.create({
  preview: {gap:8, marginTop:8},
  storageWarning:{paddingHorizontal:15,paddingTop:6},
  workspaceEntry:{gap:5,paddingVertical:8,borderTopWidth:1,borderTopColor:T.line},
  workspaceText:{color:T.text,fontSize:15,lineHeight:21},
  fileText: {color:T.text, fontFamily:Platform.OS === 'android' ? 'monospace' : 'Courier', fontSize:12, lineHeight:18},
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
