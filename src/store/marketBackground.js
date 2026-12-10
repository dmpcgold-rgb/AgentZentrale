import AsyncStorage from '@react-native-async-storage/async-storage';
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { marketSignals } from '../core/market.js';
import { MARKET_PREFS, MARKET_SENT, updateMarket } from './marketStore.js';

const TASK='agentzentrale-market-update-v1';
const CHANNEL='agentzentrale-market';

async function readPrefs(){return await AsyncStorage.getItem(MARKET_PREFS)==='on';}

TaskManager.defineTask(TASK,async()=>{
  try{
    if(!await readPrefs())return BackgroundTask.BackgroundTaskResult.Success;
    const report=await updateMarket();
    const settings=await Notifications.getPermissionsAsync();
    if(!settings.granted||!await readPrefs())return BackgroundTask.BackgroundTaskResult.Success;
    const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Vienna',hour:'2-digit',hourCycle:'h23'}).format(new Date()));
    // Preserve quiet hours and never queue a backlog during the night.
    if(hour<7||hour>=22)return BackgroundTask.BackgroundTaskResult.Success;
    let sent=[];
    try{const x=JSON.parse(await AsyncStorage.getItem(MARKET_SENT));if(Array.isArray(x))sent=x.slice(-95);}catch{}
    const signals=marketSignals(report).filter(x=>!sent.includes(x.key));
    if(signals.length){
      const combined=signals.slice(0,3).map(x=>x.title+' '+x.body).join(' · ');
      const keys=[...sent,...signals.map(x=>x.key)].slice(-100);
      // Persist before scheduling so a repeated background job never spams.
      await AsyncStorage.setItem(MARKET_SENT,JSON.stringify(keys));
      if(await readPrefs())await Notifications.scheduleNotificationAsync({
        content:{title:'AgentZentrale · Markt-Warnung',body:combined},
        trigger:Platform.OS==='android'?{channelId:CHANNEL}:null,
      });
    }
    return BackgroundTask.BackgroundTaskResult.Success;
  }catch{return BackgroundTask.BackgroundTaskResult.Failed;}
});
export async function marketAlertsEnabled(){
  try{return await readPrefs()&&await TaskManager.isTaskRegisteredAsync(TASK);}catch{return false;}
}
export async function setMarketAlerts(enabled){
  if(!enabled){
    await AsyncStorage.removeItem(MARKET_PREFS);
    if(await TaskManager.isTaskRegisteredAsync(TASK))await BackgroundTask.unregisterTaskAsync(TASK);
    return false;
  }
  if(await BackgroundTask.getStatusAsync()!==BackgroundTask.BackgroundTaskStatus.Available)
    throw Error('Android lässt Hintergrundprüfungen derzeit nicht zu.');
  if(Platform.OS==='android')await Notifications.setNotificationChannelAsync(CHANNEL,{
    name:'Markt-Warnungen',importance:Notifications.AndroidImportance.DEFAULT,
  });
  const permission=await Notifications.requestPermissionsAsync();
  if(!permission.granted)throw Error('Benachrichtigungen sind in Android nicht erlaubt.');
  // Seed the initial data to avoid an alert for an old move when first enabled.
  const baseline=marketSignals(await updateMarket()).map(x=>x.key);
  let old=[];
  try{const saved=JSON.parse(await AsyncStorage.getItem(MARKET_SENT));if(Array.isArray(saved))old=saved;}catch{}
  await AsyncStorage.setItem(MARKET_SENT,JSON.stringify([...new Set([...old,...baseline])].slice(-100)));
  if(!await TaskManager.isTaskRegisteredAsync(TASK))await BackgroundTask.registerTaskAsync(TASK,{minimumInterval:60});
  await AsyncStorage.setItem(MARKET_PREFS,'on');
  return true;
}
