export const DESK_PUSH_CHANNEL='desk-trading-v2';
export const DESK_PUSH_STORAGE='agentzentrale.desk.v2.fcm-enrollment';

export function normalizeNativeFcmToken(token){
  if(typeof token!=='string'||token.length<30||token.length>4096||
      !/^[A-Za-z0-9._:-]+$/.test(token)||/^Expo(?:nent)?PushToken/.test(token))
    throw Error('Kein gültiger nativer Android-Push-Token vorhanden.');
  return token;
}

export async function provisionNativeDeskPush({platform,configured,notifications}){
  if(platform!=='android')throw Error('Desk-Push ist in diesem Update nur für Android verfügbar.');
  if(!configured)throw Error('Die installierte APK enthält noch keine Firebase-Konfiguration für Desk-Push.');
  await notifications.setNotificationChannelAsync(DESK_PUSH_CHANNEL,{
    name:'Trading-Desk',importance:notifications.AndroidImportance.DEFAULT,
    vibrationPattern:[0,150,100,150],lockscreenVisibility:notifications.AndroidNotificationVisibility.PRIVATE,
  });
  const permission=await notifications.getPermissionsAsync();
  if(permission.granted!==true){
    const requested=await notifications.requestPermissionsAsync();
    if(requested.granted!==true)throw Error('Android-Benachrichtigungen sind nicht erlaubt. Du kannst sie in den Systemeinstellungen freigeben.');
  }
  let device;
  try {device=await notifications.getDevicePushTokenAsync();}
  catch {throw Error('Android konnte keinen FCM-Token abrufen. Prüfe Internet, Google Play-Dienste und den Firebase-Build.');}
  if(device?.type!=='android')throw Error('Kein nativer Android-Push-Token vorhanden.');
  return normalizeNativeFcmToken(device.data);
}

export function makeDeskPushEnrollment({storage,api,url,getToken}){
  async function current(){
    const raw=await storage.getItemAsync(DESK_PUSH_STORAGE);
    if(!raw)return null;
    let item;
    try{item=JSON.parse(raw);}catch{throw Error('Desk-Push-Eintrag kann nicht gelesen werden.');}
    if(item?.url!==url)throw Error('Ein anderer Desk hat noch eine Push-Zuordnung auf diesem Gerät.');
    return {url,token:normalizeNativeFcmToken(item.token),enabled:item.enabled===true};
  }
  async function enable(rotated){
    const token=normalizeNativeFcmToken(rotated??await getToken());
    const previous=await current();
    // Withdraw the old association before accepting an Android token rotation.
    if(previous&&previous.token!==token)await disable();
    const staged={token,url,enabled:false};
    await storage.setItemAsync(DESK_PUSH_STORAGE,JSON.stringify(staged));
    const reply=await api.registerPush(token);
    if(reply.ok!==true)throw Error('Der Server hat die Push-Anmeldung nicht bestätigt.');
    await storage.setItemAsync(DESK_PUSH_STORAGE,JSON.stringify({...staged,enabled:true}));
    return true;
  }
  async function disable(){
    const existing=await current();
    if(!existing)return false;
    const reply=await api.removePush(existing.token);
    if(reply.ok!==true)throw Error('Der Server hat die Push-Abmeldung nicht bestätigt.');
    await storage.deleteItemAsync(DESK_PUSH_STORAGE);
    return false;
  }
  async function test(){
    const item=await current();
    if(!item?.enabled)throw Error('Bitte zuerst die Desk-Push-Anmeldung bestätigen.');
    const reply=await api.testPush(item.token);
    if(reply.ok!==true)throw Error('Der Server hat den Test-Push nicht bestätigt.');
    return true;
  }
  return {current,enable,disable,test};
}
