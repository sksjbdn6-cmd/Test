import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {parseStatusBatch,splitStatusBatch,replaceText,MvuDisplay} from './mvu-display.mjs';
test('numbered UI translation accepts only expected keys and nonempty strings',()=>{
 assert.deepEqual([...parseStatusBatch('```json\n{"0":"안전 탐색","2":false,"99":"extra"}\n```',3)],[[0,'안전 탐색']]);
 assert.throws(()=>parseStatusBatch('not JSON',2));
});
test('batching preserves every item and order',()=>{
 const input=Array.from({length:101},(_,i)=>`状态${i}`);
 const result=splitStatusBatch(input,24,100);
 assert.deepEqual(result.flat(),input); assert.ok(result.every(a=>a.length<=24));
});
test('display replacement preserves whitespace',()=>assert.equal(replaceText('  安全探索\n','안전 탐색'),'  안전 탐색\n'));
test('stale display node is not overwritten',()=>{
 const frame={},state={nodes:new Map()},node={nodeValue:'new',isConnected:true};
 const host={frames:new Map([[frame,state]]),eligible:()=>true};
 MvuDisplay.prototype.apply.call(host,{frame,state,node,raw:'old',key:'old'},'번역');
 assert.equal(node.nodeValue,'new');
});
test('MVU blocks and HTML are sealed as whole original fragments',()=>{
 const src=readFileSync(new URL('./index.js',import.meta.url),'utf8');
 const ctx=vm.createContext({getSettings:()=>({mvuDisplay:true,translateCodeBlocks:true,sealMacros:true,sealTags:'custom'})});
 vm.runInContext(src.slice(src.indexOf('const SEAL_RX ='),src.indexOf('const TONE_DIAL_LINES =')),ctx);
 const input='正文\n<UpdateVariable><JSONPatch>[{"path":"/当前阶段","value":"安全探索"}]</JSONPatch></UpdateVariable>\n```html\n<p>{{user}}</p>\n<script>let x="中文";</script>\n```\n<custom>隐藏</custom>';
 const out=ctx.sealText(input); assert.ok(!out.sealed.includes('当前阶段')); assert.ok(!out.sealed.includes('中文'));
 assert.equal(ctx.unsealText(out.sealed,out.vault).restored,input);
 assert.equal(ctx.unsealText(out.sealed,out.vault).missing.length,0);
});

import {MVU_LIMITS,trimStatusCache} from './mvu-display.mjs';
test('persistent display cache is bounded by both item count and character budget',()=>{
 const entries=new Map(Array.from({length:3000},(_,i)=>[String(i),'가'.repeat(400)]));
 trimStatusCache(entries);
 assert.ok(entries.size<=MVU_LIMITS.cache);
 assert.ok([...entries].reduce((n,[k,v])=>n+k.length+v.length,0)<=MVU_LIMITS.cacheChars);
 assert.ok(entries.has('2999')); assert.ok(!entries.has('0'));
});
test('frame discovery attaches at most three observers and restores evicted frames',()=>{
 const old=globalThis.MutationObserver;
 globalThis.MutationObserver=class { observe(){} disconnect(){this.disconnected=true;} };
 try {
  const frames=Array.from({length:10},(_,i)=>({isConnected:true,contentDocument:{body:{}},addEventListener(){},removeEventListener(){},getBoundingClientRect:()=>({top:i*100,bottom:i*100+90})}));
  const h=Object.create(MvuDisplay.prototype);
  Object.assign(h,{root:{getBoundingClientRect:()=>({top:0,bottom:300}),querySelectorAll:()=>frames},frames:new Map(),enabled:()=>true,eligible:()=>true,queue(){}});
  h.discover(); assert.equal(h.frames.size,3);
  const [f,s]=h.frames.entries().next().value;
  const n={nodeValue:'번역'}; s.nodes.set(n,{raw:'原文',shown:'번역'});
  h.root.getBoundingClientRect=()=>({top:800,bottom:1000});
  h.discover(); assert.equal(h.frames.size,3); assert.ok(!h.frames.has(f)); assert.equal(n.nodeValue,'原文'); assert.equal(s.observer.disconnected,true);
 } finally {globalThis.MutationObserver=old;}
});
test('one batch per message budget, cache persists and no stale writes after cancellation',async()=>{
 const old=globalThis.document; globalThis.document={hidden:false};
 try {
  const h=Object.create(MvuDisplay.prototype), frame={isConnected:true}, node={isConnected:true,nodeValue:'原文'}, state={nodes:new Map(),dirty:new Set()};
  let calls=0, saved;
  const ref={frame,state,node,raw:'原文',key:'原文',message:'m'};
  Object.assign(h,{frames:new Map([[frame,state]]),cache:new Map(),failed:new Map(),budgets:new Map([['m',4]]),epoch:0,controller:new AbortController(),scope:()=> 'scope',enabled:()=>true,eligible:()=>true,messageKey:()=> 'm',collect:()=>[ref],translate:async()=>{calls++;return '{"0":"번역"}'},saveCache:x=>{saved=x;},onStats(){},onError:e=>{throw e;},queue(){},lastRequest:0,calls:0,hits:0,waiting:0});
  await h.scan(); assert.equal(calls,1); assert.equal(node.nodeValue,'번역'); assert.equal(saved[0][1],'번역');
  node.nodeValue='原文'; h.cache.clear(); h.lastRequest=0;
  await h.scan(); assert.equal(calls,1);
  h.budgets.clear(); h.translate=async()=>{h.controller.abort();return '{"0":"다른 번역"}';};
  await h.scan(); assert.equal(node.nodeValue,'原文'); assert.equal(h.cache.size,0);
 } finally {globalThis.document=old;}
});
test('cache deletion cancels pending requests without reverting translated nodes',()=>{
 const h=Object.create(MvuDisplay.prototype), node={nodeValue:'번역'}, state={nodes:new Map([[node,{raw:'原文',shown:'번역'}]]),dirty:new Set([node])};
 Object.assign(h,{epoch:0,controller:new AbortController(),frames:new Map([[{},state]]),cache:new Map([['x','y']]),failed:new Map(),report(){}});
 const old=h.controller.signal; h.clearRemembered();
 assert.equal(old.aborted,true); assert.equal(h.cache.size,0); assert.equal(state.dirty.size,0); assert.equal(node.nodeValue,'번역');
});
