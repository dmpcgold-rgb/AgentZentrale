import AsyncStorage from '@react-native-async-storage/async-storage';
import { collectMarkets } from '../core/market.js';

const KEY='agentzentrale.market.v1';
export const MARKET_PREFS='agentzentrale.market.alerts.v1';
export const MARKET_SENT='agentzentrale.market.sent.v1';
const MAX=150_000;
let pending;
export async function savedMarket(){
  try{
    const raw=await AsyncStorage.getItem(KEY);
    if(!raw||raw.length>MAX)return null;
    const value=JSON.parse(raw);
    if(!Array.isArray(value.rows)||!Array.isArray(value.news)||!Array.isArray(value.unavailable)||!Number.isFinite(Date.parse(value.checkedAt)))return null;
    return value;
  }catch{return null;}
}
export function updateMarket({force=false}={}){
  if(pending)return pending;
  pending=(async()=>{
    const previous=await savedMarket();
    if(!force&&previous&&Date.now()-Date.parse(previous.checkedAt)<30*60*1000)return previous;
    const report=await collectMarkets({previous});
    try{
      const data=JSON.stringify(report);
      if(data.length<=MAX)await AsyncStorage.setItem(KEY,data);
    }catch{ /* Display the current request even if local cache is unavailable. */ }
    return report;
  })().finally(()=>{pending=null;});
  return pending;
}
