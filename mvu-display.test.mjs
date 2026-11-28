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
