import {test} from 'node:test';
import assert from 'node:assert/strict';
import {provisionNativeDeskPush,makeDeskPushEnrollment,normalizeNativeFcmToken,DESK_PUSH_CHANNEL} from '../src/core/desk-push.js';
import {createDeskApi} from '../src/api/desk-v2.js';
const native='e-fixture-android-native-token:6um2jF12p3_LD4-123456789';
const rotated='e-fixture-android-native-token:rotated-12p3_LD4-123456789';
function notices(allowed=true,granted=false){
  const calls=[];
  return {calls,AndroidImportance:{DEFAULT:3},AndroidNotificationVisibility:{PRIVATE:0},
    async setNotificationChannelAsync(channel){calls.push(channel);},
    async getPermissionsAsync(){calls.push('get-permission');return {granted};},
    async requestPermissionsAsync(){calls.push('ask-permission');return {granted:allowed};},
    async getDevicePushTokenAsync(){calls.push('native-token');return {type:'android',data:native};}};
}
test('missing configuration does not request privileges; denied consent cannot obtain a token',async()=>{
  const unsupported=notices();
  await assert.rejects(provisionNativeDeskPush({platform:'android',configured:false,notifications:unsupported}),/Firebase-Konfiguration/);
  assert.deepEqual(unsupported.calls,[]);
  const denied=notices(false);
  await assert.rejects(provisionNativeDeskPush({platform:'android',configured:true,notifications:denied}),/nicht erlaubt/);
  assert.deepEqual(denied.calls,[DESK_PUSH_CHANNEL,'get-permission','ask-permission']);
});
test('native token follows channel and permission; Expo tokens are never accepted',async()=>{
  const device=notices(),token=await provisionNativeDeskPush({platform:'android',configured:true,notifications:device});
  assert.equal(token,native);
  assert.deepEqual(device.calls,[DESK_PUSH_CHANNEL,'get-permission','ask-permission','native-token']);
  const already=notices(true,true);
  await provisionNativeDeskPush({platform:'android',configured:true,notifications:already});
  assert.deepEqual(already.calls,[DESK_PUSH_CHANNEL,'get-permission','native-token']);
  assert.throws(()=>normalizeNativeFcmToken('ExponentPushToken[random-abcdefghijklmnopqrstuvwxyz]'));
});
test('server acknowledgement controls state, staged tokens are revocable and rotation deregisters first',async()=>{
  let value=null,token=native,confirm=false;
  const calls=[];
  const storage={getItemAsync:async()=>value,setItemAsync:async(_,v)=>{value=v;},deleteItemAsync:async()=>{value=null;}};
  const api={
    registerPush:async token=>{calls.push(['register',token]);return {ok:confirm};},
    removePush:async token=>{calls.push(['remove',token]);return {ok:true};},
    testPush:async token=>{calls.push(['test',token]);return {ok:true};},
  };
  const enrollment=makeDeskPushEnrollment({storage,api,url:'https://desk.example.at',getToken:async()=>token});
  await assert.rejects(enrollment.enable(),/nicht bestätigt/);
  assert.equal((await enrollment.current()).enabled,false);
  await assert.rejects(enrollment.test(),/zuerst/);
  confirm=true;
  await enrollment.enable();
  assert.equal((await enrollment.current()).enabled,true);
  await enrollment.test();
  token=rotated;
  await enrollment.enable();
  assert.deepEqual(calls.slice(-2),[['remove',native],['register',rotated]]);
  await enrollment.disable();
  assert.equal(await enrollment.current(),null);
});
test('push REST is authenticated, uses only token body, and does not use a local notification adapter',async()=>{
  const records=[], secret='desk-client-fixture-only-123456';
  const api=createDeskApi({url:'https://desk.example.at',token:secret},{fetcher:async(url,params)=>{
    records.push({url,...params});
    return new Response('{"ok":true}',{status:200});
  }});
  await api.registerPush(native);await api.testPush(native);await api.removePush(native);
  assert.deepEqual(records.map(x=>[x.method,x.url.replace('https://desk.example.at','')]),[
    ['POST','/v1/desk/push/devices'],['POST','/v1/desk/push/test'],['DELETE','/v1/desk/push/devices'],
  ]);
  assert.ok(records.every(x=>x.headers.Authorization==='Bearer '+secret&&!x.url.includes(native)));
  assert.ok(records.every(x=>JSON.stringify(JSON.parse(x.body))===JSON.stringify({token:native})));
});
