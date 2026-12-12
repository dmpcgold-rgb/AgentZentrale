import {useEffect,useMemo,useRef,useState} from 'react';
import {AppState} from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {createNativeDeskPush,deskNativePushConfigured,watchAndroidPushTokens} from './deskPushNative.js';
import {asDeskSnapshot,createDeskApi,DeskApiError,normalizeDeskCredentials,watchDesk} from '../api/desk-v2.js';

const KEY='agentzentrale.tradingdesk.v2.connection';
const options={keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY};

export function useTradingDeskServer(active=true){
  const [config,setConfig]=useState(null),[loading,setLoading]=useState(true);
  const [connection,setConnection]=useState('idle'),[snapshot,setSnapshot]=useState(null),[events,setEvents]=useState([]);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [push,setPush]=useState(null),[pushNotice,setPushNotice]=useState(''),[pushBusy,setPushBusy]=useState(false);
  const watch=useRef(null),locked=useRef(false),epoch=useRef(0);
  const api=useMemo(()=>config?createDeskApi(config):null,[config]);
  const pushManager=useMemo(()=>api?createNativeDeskPush(api,config.url):null,[api,config]);
  useEffect(()=>{
    let current=true;
    if(!pushManager){setPush(null);return;}
    pushManager.current().then(row=>{if(current)setPush(row?{enabled:row.enabled}:null);})
      .catch(()=>{if(current)setPushNotice('Desk-Push-Zuordnung konnte nicht geprüft werden.');});
    return ()=>{current=false;};
  },[pushManager]);
  useEffect(()=>{
    if(!pushManager||!push?.enabled||!deskNativePushConfigured)return;
    const listener=watchAndroidPushTokens(event=>{
      if(!locked.current&&event?.type==='android')void updatePush('enable',event.data);
    });
    return ()=>listener.remove();
  },[pushManager,push?.enabled]);

  async function updatePush(action,rotated=null){
    if(locked.current||!pushManager||!['enable','disable','test'].includes(action))return false;
    locked.current=true;setPushBusy(true);setPushNotice('');
    const generation=epoch.current;
    try{
      await pushManager[action](rotated);
      const row=await pushManager.current();
      if(generation!==epoch.current)return false;
      setPush(row?{enabled:row.enabled}:null);
      setPushNotice(action==='test'?'Test-Push vom Server angenommen. Der Empfang am Gerät ist damit noch nicht bestätigt.':
        action==='enable'?(rotated?'Android-Push-Zuordnung aktualisiert.':'Dieses Gerät ist für echte Server-Pushs angemeldet.'):
        'Dieses Gerät wurde beim Server abgemeldet.');
      return true;
    } catch(problem){
      const row=await pushManager.current().catch(()=>null);
      if(generation===epoch.current){
        if(row)setPush({enabled:row.enabled});
        setPushNotice(problem?.message??'Desk-Push konnte nicht geändert werden.');
      }
      return false;
    } finally {locked.current=false;if(generation===epoch.current)setPushBusy(false);}
  }
  useEffect(()=>{
    let current=true;
    SecureStore.getItemAsync(KEY,options).then(raw=>{
      if(!current||!raw)return;
      const parsed=JSON.parse(raw);
      setConfig(normalizeDeskCredentials(parsed.url,parsed.token));
    }).catch(()=>{if(current)setError('Die Desk-Verbindung konnte nicht gelesen werden.');})
      .finally(()=>{if(current)setLoading(false);});
    return ()=>{current=false;epoch.current++;};
  },[]);
  useEffect(()=>{
    if(!active||!api)return;
    const client=watchDesk(api,{onState:setConnection,onSnapshot:setSnapshot,onEvents:setEvents,
      onError:problem=>setError(problem?.message??'')});
    watch.current=client;
    if(AppState.currentState!=='background'&&AppState.currentState!=='inactive')client.start();
    const listener=AppState.addEventListener('change',next=>{
      if(next==='active')client.start();
      else client.stop();
    });
    return ()=>{listener.remove();client.stop();if(watch.current===client)watch.current=null;};
  },[active,api]);

  async function save(url,token){
    if(locked.current)return false;
    locked.current=true;setBusy(true);setError('');
    const generation=epoch.current;
    try{
      const next=normalizeDeskCredentials(url,token);
      const candidate=createDeskApi(next);
      await candidate.health();
      const verified=asDeskSnapshot(await candidate.snapshot());
      if(generation!==epoch.current)return false;
      if(config&&next.url!==config.url&&await pushManager?.current())await pushManager.disable();
      await SecureStore.setItemAsync(KEY,JSON.stringify(next),options);
      if(generation!==epoch.current)return false;
      watch.current?.stop();
      setSnapshot(verified);setEvents([]);setConnection('connecting');setConfig(next);
      return true;
    } catch(problem){
      if(generation===epoch.current)setError(problem?.message??'Verbindung fehlgeschlagen.');
      return false;
    } finally {locked.current=false;if(generation===epoch.current)setBusy(false);}
  }
  async function disconnect(){
    if(locked.current)return false;
    locked.current=true;setBusy(true);setError('');
    try{
      if(await pushManager?.current())await pushManager.disable();
      await SecureStore.deleteItemAsync(KEY,options);
      setPush(null);setPushNotice('');
      watch.current?.stop();
      setConfig(null);setSnapshot(null);setEvents([]);setConnection('idle');
      return true;
    } catch(problem) {
      setError(problem?.message??'Desk-Verbindung konnte nicht entfernt werden.');return false;
    } finally{locked.current=false;setBusy(false);}
  }
  async function command(name,...args){
    if(locked.current)return false;
    if(!api||!['live','polling'].includes(connection)||!snapshot?.health?.db){
      setError('Kein bestätigter Serverzustand. Die Änderung wurde nicht gesendet.');return false;
    }
    const allowed=['chat','analyse','switchMode','setRunning','configureAgent'];
    if(!allowed.includes(name))throw new DeskApiError('unsupported','Nicht unterstützte Desk-Aktion.');
    const generation=epoch.current;
    locked.current=true;setBusy(true);setError('');
    try{
      await api[name](...args);
      if(generation===epoch.current)void watch.current?.refresh();
      return true;
    }catch(problem){
      if(generation===epoch.current)setError(problem?.message??'Änderung fehlgeschlagen.');
      return false;
    }finally{locked.current=false;if(generation===epoch.current)setBusy(false);}
  }
  return {connected:!!config,url:config?.url??'',loading,connection,snapshot,events,error,busy,
    save,disconnect,command,readTick:api?.tick,push,pushNotice,pushBusy,pushConfigured:deskNativePushConfigured,updatePush,refresh:()=>watch.current?.refresh()};
}
