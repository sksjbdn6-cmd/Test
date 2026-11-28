// Display-only translation of accessible Tavern Helper message frames.
// No chat/MVU writes, no iframe reloads, no injected script, no network from iframe.
export function parseStatusBatch(raw, size) {
    const text = String(raw ?? '').trim().replace(/^```(?:json)?\s*\n/i, '').replace(/\n```$/, '');
    const obj = JSON.parse(text);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('Invalid status translation');
    const result = new Map();
    for (let i = 0; i < size; i++) {
        const value = obj[String(i)];
        if (typeof value === 'string' && value.trim() && value.length <= 12000) result.set(i, value.trim());
    }
    return result;
}
export function splitStatusBatch(values, maxItems = 24, maxChars = 3500) {
    const batches = []; let batch = [], length = 0;
    for (const value of values) {
        if (batch.length && (batch.length >= maxItems || length + value.length > maxChars)) {
            batches.push(batch); batch = []; length = 0;
        }
        batch.push(value); length += value.length;
    }
    if (batch.length) batches.push(batch);
    return batches;
}
export function replaceText(raw, translated) {
    return raw.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a, _b, c) => a + translated + c);
}
export const MVU_LIMITS = Object.freeze({ frames: 3, pending: 200, cache: 2500, cacheChars: 500000, requests: 5, interval: 3000, failed: 500, messages: 500, nodeRecords: 1500, nodeChars: 300000 });
const SELECTOR = '.mes .mes_text .TH-render iframe';
const FOREIGN = /[\u3400-\u9fff\u3040-\u30ff]/u;
const SKIP = 'script,style,code,pre,textarea,input,select,button,[contenteditable],svg,[hidden],[aria-hidden="true"]';
export function trimStatusCache(cache) {
    let chars = 0;
    for (const [k,v] of cache) chars += k.length + v.length;
    while (cache.size > MVU_LIMITS.cache || chars > MVU_LIMITS.cacheChars) {
        const k = cache.keys().next().value;
        chars -= k.length + cache.get(k).length; cache.delete(k);
    }
    return cache;
}
export class MvuDisplay {
    constructor({root, eligible, scope, translate, enabled, messageKey, loadCache = () => [], saveCache = () => {}, onStats = () => {}, onError = () => {}}) {
        Object.assign(this, {root, eligible, scope, translate, enabled, messageKey, loadCache, saveCache, onStats, onError});
        this.frames = new Map(); this.cache = new Map(); this.failed = new Map(); this.budgets = new Map();
        this.epoch = 0; this.timer = null; this.busy = false; this.pending = false; this.stopped = false;
        this.discovery = true; this.lastRequest = 0; this.calls = 0; this.hits = 0; this.waiting = 0;
        this.controller = new AbortController(); this.load();
        this.observer = new MutationObserver(records => {
            if (records.some(r => [...r.addedNodes,...r.removedNodes].some(n => n.nodeType === 1 && (n.matches?.('iframe,.mes,.TH-render') || n.querySelector?.('iframe,.mes,.TH-render'))))) this.queue();
        });
        this.observer.observe(root, {childList:true, subtree:true});
        this.onViewport = () => this.queue();
        root.addEventListener('scroll', this.onViewport, {passive:true,capture:true});
        root.addEventListener('click', this.onViewport, true);
        this.onVisibility = () => { if (!document.hidden) this.queue(); else { clearTimeout(this.timer); this.timer=null; } };
        document.addEventListener('visibilitychange', this.onVisibility);
        this.queue();
    }
    load() {
        this.cache = new Map();
        try { for (const pair of this.loadCache() || []) if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') this.cache.set(...pair); } catch(e) { this.onError(e); }
        trimStatusCache(this.cache);
    }
    report() { this.onStats({frames:this.frames.size, requests:this.calls, hits:this.hits, pending:this.waiting, cache:this.cache.size, busy:this.busy}); }
    queue(discover = true, delay = 800) {
        if (this.stopped) return;
        if (discover) this.discovery = true;
        if (document.hidden) return;
        if (this.busy) { this.pending = true; return; }
        if (this.timer) return;
        this.timer = setTimeout(() => { this.timer = null; void this.scan(); }, delay);
    }
    clearFrame(frame, state) {
        state.observer?.disconnect();
        frame.removeEventListener('load', state.load);
        for (const [node, record] of state.nodes) if (node.nodeValue === record.shown) node.nodeValue = record.raw;
        state.nodes.clear(); state.nodeChars=0; state.dirty.clear(); this.frames.delete(frame);
    }
    reset({clear = false} = {}) {
        this.epoch++; this.controller.abort(); this.controller = new AbortController();
        clearTimeout(this.timer); this.timer=null; this.pending=false;
        this.failed.clear(); this.budgets.clear(); this.calls=0; this.hits=0; this.waiting=0;
        for (const [frame, state] of this.frames) this.clearFrame(frame, state);
        if (clear) this.cache.clear(); else this.load();
        this.queue(); this.report();
    }
    clearRemembered() {
        this.epoch++; this.controller.abort(); this.controller=new AbortController();
        clearTimeout(this.timer); this.timer=null; this.pending=false; this.cache.clear(); this.failed.clear();
        for (const state of this.frames.values()) state.dirty.clear();
        this.report();
    }
    retryVisible() {
        this.failed.clear();
        for (const [frame,state] of this.frames) { this.budgets.delete(this.messageKey(frame)); state.dirty.add(state.doc?.body); }
        this.queue();
    }
    destroy() {
        this.stopped = true; this.epoch++; this.controller.abort(); clearTimeout(this.timer); this.timer=null;
        this.observer.disconnect(); this.root.removeEventListener('scroll',this.onViewport,true); this.root.removeEventListener('click',this.onViewport,true);
        document.removeEventListener('visibilitychange',this.onVisibility);
        for (const [frame, state] of this.frames) this.clearFrame(frame, state);
        this.cache.clear(); this.failed.clear(); this.budgets.clear(); this.waiting=0; this.report();
    }
    discover() {
        this.discovery = false;
        const bounds = this.root.getBoundingClientRect();
        const candidates = this.enabled() ? [...this.root.querySelectorAll(SELECTOR)].filter(f => this.eligible(f)) : [];
        // Visible (or just outside viewport) first; retain latest eligible frame for delayed rendering.
        const near = candidates.filter(f => { const r=f.getBoundingClientRect(); return r.bottom >= bounds.top-100 && r.top <= bounds.bottom+100; });
        const selected = new Set([...new Set([...near.reverse(), ...candidates.slice(-1)])].slice(0,MVU_LIMITS.frames));
        for (const [frame,state] of this.frames) if (!selected.has(frame) || !frame.isConnected) this.clearFrame(frame,state);
        for (const frame of selected) {
            let state=this.frames.get(frame);
            if (!state) {
                state={doc:null,nodes:new Map(),nodeChars:0,dirty:new Set(),observer:null,load:()=>this.queue()};
                this.frames.set(frame,state); frame.addEventListener('load',state.load);
            }
            let doc;
            try { doc=frame.contentDocument; } catch { continue; }
            if (!doc?.body) {
                state.observer?.disconnect(); state.observer=null; state.nodes.clear(); state.nodeChars=0; state.dirty.clear(); state.doc=null; continue;
            }
            if (doc===state.doc) continue;
            state.observer?.disconnect(); state.nodes.clear(); state.nodeChars=0; state.dirty.clear(); state.doc=doc; state.dirty.add(doc.body);
            state.observer=new MutationObserver(records=>{
                for (const r of records) {
                    if (r.type==='characterData') {
                        const own=state.nodes.get(r.target);
                        if (own?.shown===r.target.nodeValue) continue;
                        state.dirty.add(r.target);
                    } else if (r.type==='attributes') state.dirty.add(r.target);
                    else { for (const n of r.addedNodes) state.dirty.add(n); if (r.removedNodes.length) state.prune=true; }
                    if (state.dirty.size>64) { state.dirty.clear(); state.dirty.add(doc.body); break; }
                }
                if (state.dirty.size || state.prune) this.queue(false);
            });
            state.observer.observe(doc.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','style','class','open','aria-hidden']});
        }
    }
    markDirty(ref) {
        if (this.frames.get(ref.frame)!==ref.state || !ref.node.isConnected || ref.node.nodeValue!==ref.raw) return;
        const dirty=ref.state.dirty;
        if (dirty.size>=64) { dirty.clear(); dirty.add(ref.state.doc?.body); }
        else dirty.add(ref.node);
    }
    collect() {
        const refs=[];
        for (const [frame,state] of this.frames) {
            const doc=state.doc;
            if (!doc?.body || !this.eligible(frame)) continue;
            const message=this.messageKey(frame), scope=this.scope();
            if (state.prune || state.dirty.size) for (const [node,record] of state.nodes) if (!node.isConnected || node.nodeValue!==record.shown) { state.nodes.delete(node); state.nodeChars-=record.raw.length+record.shown.length; }
            state.prune=false;
            const roots=state.dirty.size>64 ? [doc.body] : [...state.dirty]; state.dirty.clear();
            const seen=new Set();
            const visit=node=>{
                if (seen.has(node) || state.nodes.has(node) || state.nodes.size >= MVU_LIMITS.nodeRecords || state.nodeChars >= MVU_LIMITS.nodeChars) return;
                seen.add(node);
                const parent=node.parentElement, raw=node.nodeValue||'', key=raw.trim();
                if (!key || !parent || parent.closest(SKIP) || !FOREIGN.test(key) || key.length>6000 || !parent.getClientRects().length) return;
                const style=doc.defaultView?.getComputedStyle(parent);
                if (style?.visibility==='hidden' || style?.display==='none') return;
                const cached=this.cache.get(scope+'\0'+key);
                const ref={frame,state,node,raw,key,message};
                if (cached) { this.hits++; this.apply(ref,cached); return; }
                if ((this.budgets.get(message)||0)>=MVU_LIMITS.requests || (this.failed.get(scope+'\0'+key)||0)>=2) return;
                if (refs.length<MVU_LIMITS.pending) refs.push(ref);
                else state.overflow=true;
            };
            for (const root of roots) {
                if (!root?.isConnected || root.ownerDocument!==doc) continue;
                if (root.nodeType===3) { visit(root); continue; }
                if (root.nodeType!==1 || root.closest(SKIP)) continue;
                const walker=doc.createTreeWalker(root,4); let node;
                while ((node=walker.nextNode())) visit(node);
            }
        }
        return refs;
    }
    apply(ref, translated) {
        if (!translated || translated===ref.key || this.frames.get(ref.frame)!==ref.state || !ref.node.isConnected || ref.node.nodeValue!==ref.raw || !this.eligible(ref.frame)) return;
        if (ref.state.nodes.size >= MVU_LIMITS.nodeRecords || (ref.state.nodeChars||0) >= MVU_LIMITS.nodeChars) return;
        const shown=replaceText(ref.raw,translated);
        if (ref.message && this.messageKey(ref.frame)!==ref.message) return;
        if (ref.state.doc && ref.frame.contentDocument!==ref.state.doc) return;
        const chars=ref.raw.length+shown.length;
        if ((ref.state.nodeChars||0)+chars>MVU_LIMITS.nodeChars) return;
        ref.state.nodeChars=(ref.state.nodeChars||0)+chars;
        ref.state.nodes.set(ref.node,{raw:ref.raw,shown}); ref.node.nodeValue=shown;
    }
    async scan() {
        if (this.stopped || this.busy || document.hidden) return;
        this.busy=true;
        const epoch=this.epoch, scope=this.scope(), signal=this.controller.signal;
        const current=()=>!this.stopped && !signal.aborted && this.enabled() && this.epoch===epoch && this.scope()===scope;
        try {
            if (this.discovery) this.discover();
            if (!current()) return;
            const refs=this.collect(); this.waiting=refs.length;
            const groups=new Map();
            for (const r of refs) {
                const k=scope+'\0'+r.key, message=r.message;
                if (!message || (this.failed.get(k)||0)>=2 || (this.budgets.get(message)||0)>=MVU_LIMITS.requests) continue;
                if (!groups.has(message)) groups.set(message,new Set()); groups.get(message).add(r.key);
            }
            for (const [message,keys] of groups) for (const batch0 of splitStatusBatch(keys)) {
                if (!current()) return;
                if (document.hidden) { for (const r of refs) this.markDirty(r); return; }
                const batch=batch0.filter(k=>!this.cache.has(scope+'\0'+k) && refs.some(r=>r.key===k && r.message===message && r.frame.isConnected && r.node.isConnected && r.node.nodeValue===r.raw && this.eligible(r.frame) && this.messageKey(r.frame)===message));
                if (!batch.length) continue;
                if ((this.budgets.get(message)||0)>=MVU_LIMITS.requests) break;
                const wait=MVU_LIMITS.interval-(Date.now()-this.lastRequest);
                if (wait>0) {
                    // No sleeping async jobs: one scheduler handles the next pass.
                    for (const r of refs) this.markDirty(r);
                    this.pending=true; this.nextDelay=wait; return;
                }
                this.budgets.set(message,(this.budgets.get(message)||0)+1);
                while(this.budgets.size>MVU_LIMITS.messages) this.budgets.delete(this.budgets.keys().next().value);
                this.lastRequest=Date.now(); this.calls++; this.report();
                let result=new Map();
                try { result=parseStatusBatch(await this.translate(batch,signal),batch.length); } catch(e) { if(current()) this.onError(e); }
                if (!current()) return;
                this.lastRequest=Date.now();
                for (let i=0;i<batch.length;i++) {
                    const k=scope+'\0'+batch[i], v=result.get(i);
                    if(v) { this.failed.delete(k); this.cache.delete(k); this.cache.set(k,v); } else this.failed.set(k,(this.failed.get(k)||0)+1);
                }
                for (const r of refs) this.apply(r,this.cache.get(scope+'\0'+r.key));
                trimStatusCache(this.cache);
                while(this.failed.size>MVU_LIMITS.failed) this.failed.delete(this.failed.keys().next().value);
                this.saveCache([...this.cache]);
                for (const r of refs) if (r.node.isConnected && r.node.nodeValue===r.raw && !this.cache.has(scope+'\0'+r.key) && (this.failed.get(scope+'\0'+r.key)||0)<2) this.markDirty(r);
                for (const state of this.frames.values()) if (state.overflow) { state.overflow=false; state.dirty.add(state.doc?.body); }
                this.pending=true;
            }
        } catch(e) { if(current()) this.onError(e); }
        finally { this.busy=false; this.waiting=0; if (!this.stopped) this.report(); if(this.pending) { this.pending=false; const d=this.nextDelay||800; this.nextDelay=0; this.queue(false,d); } }
    }
}
