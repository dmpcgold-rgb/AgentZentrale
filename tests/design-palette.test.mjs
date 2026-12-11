import assert from 'node:assert/strict';
import test from 'node:test';
import {T,accents,toolAccent} from '../src/theme.js';
const luminance=color=>color.slice(1).match(/../g).map(s=>parseInt(s,16)/255)
  .map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
test('Application text and all tool colors meet AA contrast at normal size',()=>{
  for(const background of [T.bg,T.surface,T.surface2]){
    assert.ok(contrast(T.text,background)>=4.5);
    assert.ok(contrast(T.muted,background)>=4.5);
  }
  assert.ok(contrast(T.accent,T.accentText)>=4.5);
  for(const [name,{ink,bg}] of Object.entries(accents)) assert.ok(contrast(ink,bg)>=4.5,name);
  for(const name of Object.values(toolAccent)) assert.ok(accents[name],name);
});
