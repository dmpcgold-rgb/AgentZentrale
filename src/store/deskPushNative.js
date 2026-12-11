import {Platform} from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import {makeDeskPushEnrollment,provisionNativeDeskPush} from '../core/desk-push.js';

const storage={
  getItemAsync:key=>SecureStore.getItemAsync(key),
  setItemAsync:(key,value)=>SecureStore.setItemAsync(key,value,{keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY}),
  deleteItemAsync:key=>SecureStore.deleteItemAsync(key),
};
export const deskNativePushConfigured=Platform.OS==='android'&&Constants.expoConfig?.extra?.deskNativeFcm===true;
export const createNativeDeskPush=(api,url)=>makeDeskPushEnrollment({storage,api,url,getToken:()=>
  provisionNativeDeskPush({platform:Platform.OS,configured:deskNativePushConfigured,notifications:Notifications})});

// The operating system displays genuine FCM notification messages in the background.
// This handler only covers the same server-originated messages while the app is in use.
Notifications.setNotificationHandler({
  handleNotification:async notification=>{
    const incoming=notification?.request?.content?.data;
    const desk=incoming?.desk==='v2';
    return {shouldShowBanner:desk,shouldShowList:desk,shouldPlaySound:desk,shouldSetBadge:false};
  },
});
export const watchAndroidPushTokens=callback=>Notifications.addPushTokenListener(callback);
