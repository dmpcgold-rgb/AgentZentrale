import { SafeAreaView } from 'react-native-safe-area-context';
import React, { useState } from 'react';
import { Alert, Keyboard, ScrollView, Text, TextInput, View, Pressable, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AGENTS } from '../core/engine';
import { useData } from '../store/DataContext';
import { T, accents, toolAccent } from '../theme';
import { ActionButton, Body, Card, Heading, Muted, Section, styles } from '../components/Kit';

const examples = ['Aufgabe Rechnungen prüfen', 'Notiz Ideen für mein Projekt', 'Recherchiere Android Sicherheit', 'E-Mail Anfrage zum Angebot', 'Termin Besprechung am Freitag'];
export default function HubScreen({ navigation }) {
  const { data, submitCommand, apply, storageError } = useData();
  const [panel, setPanel] = useState(null);
  const { width, fontScale } = useWindowDimensions();
  const twoColumns = width >= 320 && fontScale <= 1.25;
  const toggle = key => setPanel(current => current === key ? null : key);
  const go = key => navigation.getParent()?.navigate(key);
  const [command, setCommand] = useState('');
  const [feedback, setFeedback] = useState(null);
  const openCount = data.tasks.filter(t => !t.done).length;
  const pendingCount = data.approvals.filter(a => a.status === 'pending').length;

  function submit() {
    const result = submitCommand(command);
    setFeedback(result);
    if (result.ok) { setCommand(''); Keyboard.dismiss(); }
  }
  function deleteNote(note) {
    Alert.alert('Notiz löschen?', note.content, [
      { text: 'Abbrechen', style: 'cancel' },
      { text: 'Löschen', style: 'destructive', onPress: () => apply({ type: 'DELETE_NOTE', id: note.id }) }
    ]);
  }

  return <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: T.bg }}>
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 12, paddingVertical: 10,
        marginBottom: 12, borderRadius: 20, backgroundColor: '#222940' }}>
        <View accessible={false} style={{width:42,height:42,borderRadius:15,backgroundColor:accents.mint.bg,alignItems:'center',justifyContent:'center'}}>
          <Ionicons name="sparkles" size={23} color={accents.mint.ink} />
        </View>
        <View style={{ flex: 1, paddingRight: 10 }}>
          <Text accessibilityRole="header" style={[styles.pageTitle,{fontSize:24,marginBottom:1}]}>AgentZentrale</Text>
          <Muted>Deine Übersicht</Muted>
        </View>
        <Pressable onPress={() => navigation.getParent()?.navigate('Einstellungen')} accessibilityRole="button" accessibilityLabel="Einstellungen öffnen" style={{ padding: 12, backgroundColor: T.surface, borderRadius: 15, minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="settings-outline" color={T.text} size={24} />
        </Pressable>
      </View>

      {storageError ? <Card style={{ borderColor: T.red }}><Body style={{ color: T.red }}>{storageError}</Body></Card> : null}
      <View style={{ flexDirection: twoColumns ? 'row' : 'column', gap: 8, marginBottom: 8 }}>
        <Tile title="Offene Aufgaben" icon="checkbox-outline" palette="mint" count={openCount} onPress={() => navigation.navigate('Aufgaben')} />
        <Tile title="Freigaben" icon="shield-checkmark-outline" palette="peach" count={pendingCount} onPress={() => navigation.navigate('Freigaben')} />
      </View>
      <Text accessibilityRole="header" style={[styles.itemTitle, { marginVertical: 8 }]}>Agenten & Werkzeuge</Text>
      {[[['Markt und Welt', 'trending-up-outline', 'Markt'], ['GitHub-Agent', 'code-slash-outline', 'GitHub']],
        [['WESTbahn', 'train-outline', 'WESTbahn'], ['Verlauf', 'time-outline', 'Verlauf']]].map(row =>
        <View key={row[0][2]} style={{ flexDirection: twoColumns ? 'row' : 'column', gap: 8, marginBottom: 8 }}>
          {row.map(([title, icon, key]) => <Tile key={key} title={title} icon={icon} palette={toolAccent[key]} onPress={() => go(key)} />)}
        </View>)}
      <View style={{ gap: 6, marginTop: 6 }}>
        <PanelButton title="Schnellbefehle" expanded={panel === 'commands'} onPress={() => toggle('commands')} />
        <PanelButton title={`Notizen (${data.notes.length})`} expanded={panel === 'notes'} onPress={() => toggle('notes')} />
        <PanelButton title="Agentenübersicht" expanded={panel === 'agents'} onPress={() => toggle('agents')} />
      </View>
      {panel === 'commands' ? <>
      <Card style={{ marginTop: 4, borderColor: T.accent }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, marginBottom: 8 }}>
          <Ionicons name="sparkles-outline" size={23} color={T.accent} />
          <Text style={styles.itemTitle}>Was soll ich erledigen?</Text>
        </View>
        <Muted style={{ marginBottom: 12 }}>Gib einen der unterstützten deutschen Befehle ein. Die App erklärt, was wirklich ausgeführt wird.</Muted>
        <TextInput
          value={command} onChangeText={setCommand} accessibilityLabel="Befehl für AgentZentrale"
          placeholder="z. B. Notiz Standplatz prüfen" placeholderTextColor={T.muted}
          multiline maxLength={1000} style={[styles.input, { minHeight: 96, textAlignVertical: 'top', marginBottom: 10 }]}
        />
        <ActionButton title="Befehl ausführen" icon="arrow-forward-circle-outline" onPress={submit} disabled={!command.trim()} />
        {feedback ? <View accessibilityLiveRegion="polite" style={{ marginTop: 11, padding: 10, borderRadius: 10, backgroundColor: T.surface2 }}>
          <Body style={{ color: feedback.ok ? T.accent : T.red }}>{feedback.message}</Body>
        </View> : null}
      </Card>

      <Section>
        <Heading subtitle="Antippen, um einen Beispielbefehl einzusetzen">Schnellbefehle</Heading>
        <View style={{ gap: 8 }}>
          {examples.map(ex => <Pressable key={ex} onPress={() => { setCommand(ex); setFeedback(null); }} accessibilityRole="button" accessibilityLabel={`Befehl einsetzen: ${ex}`} style={{ backgroundColor: T.surface2, padding: 13, borderRadius: 13, borderColor: T.line, borderWidth: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 9 }}>
            <Ionicons name="arrow-forward-outline" color={T.accent} size={17}/>
            <Text style={{ color: T.text, flex: 1 }}>{ex}</Text>
          </Pressable>)}
        </View>
      </Section>

      </> : null}
      {panel === 'agents' ? <Section>
        <Heading subtitle="Aktuelle Funktionen und geplante Erweiterungen">Spezialisierte Agenten</Heading>
        {AGENTS.map(agent => {const paint=accents[toolAccent[agent.id]]??accents.blue;return <Card key={agent.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ width: 42, height: 42, borderRadius: 15, backgroundColor: paint.bg, justifyContent: 'center', alignItems: 'center' }}>
            <Ionicons name={agent.icon} size={22} color={agent.active ? paint.ink : T.muted}/>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.itemTitle}>{agent.name}</Text>
            <Muted>{agent.description}</Muted>
          </View>
          <Text style={{ color: agent.active ? T.accent : T.orange, fontSize: 12, fontWeight: '700' }}>{agent.active && ['ai','code'].includes(agent.id) ? 'Server' : agent.active ? 'Lokal' : 'Später'}</Text>
        </Card>;})}
      </Section> : null}

      {panel === 'notes' ? <Section>
        <Heading subtitle="Nur lokal auf deinem Gerät">Deine letzten Notizen</Heading>
        {data.notes.length === 0 ? <Muted>Noch keine Notizen. Probiere „Notiz …“.</Muted> : data.notes.slice(0, 5).map(n => <Card key={n.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Body style={{ flex: 1 }}>{n.content}</Body>
          <Pressable accessibilityRole="button" accessibilityLabel="Notiz löschen" onPress={() => deleteNote(n)} style={{ minHeight: 48, minWidth: 48, justifyContent: 'center', alignItems: 'center' }}><Ionicons name="trash-outline" color={T.red} size={19}/></Pressable>
        </Card>)}
      </Section> : null}
    </ScrollView>
  </SafeAreaView>;
}


function Tile({title, icon, count, palette, onPress}) {
  const paint=accents[palette]??accents.blue;
  return <Pressable accessibilityRole="button" accessibilityLabel={count === undefined ? title : `${title}: ${count}`} onPress={onPress}
    style={({pressed}) => [tile, {flex: 1, minHeight: 62, paddingHorizontal: 10, paddingVertical: 8, opacity: pressed ? .7 : 1}]}>
    <View accessible={false} style={{width:34,height:34,borderRadius:11,backgroundColor:paint.bg,alignItems:'center',justifyContent:'center'}}>
      <Ionicons name={icon} size={18} color={paint.ink} />
    </View>
    <View style={{flex: 1, minWidth: 0}}>
      {count !== undefined ? <Text style={{color: paint.ink, fontSize: 22, fontWeight: '900'}}>{count}</Text> : null}
      <Text style={{color: T.text, fontSize: 14, fontWeight: '700'}}>{title}</Text>
    </View>
  </Pressable>;
}

function PanelButton({title, expanded, onPress}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{expanded}} onPress={onPress}
    style={({pressed}) => [tile, {minHeight: 48, paddingHorizontal: 12, paddingVertical: 6, borderColor: expanded ? T.accent : T.line, opacity: pressed ? .7 : 1}]}>
    <Text style={[styles.itemTitle, {flex: 1, fontSize: 14}]}>{title}</Text>
    <Ionicons name={expanded ? 'chevron-up-outline' : 'chevron-down-outline'} size={18} color={T.muted} />
  </Pressable>;
}

const tile = {flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderColor: T.line, borderRadius: 17, backgroundColor: T.surface};
