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
export class MvuDisplay {
    constructor({root, eligible, scope, translate, enabled, onError = () => {}}) {
        Object.assign(this, {root, eligible, scope, translate, enabled, onError});
        this.frames = new Map(); this.cache = new Map(); this.failed = new Map();
        this.epoch = 0; this.timer = null; this.busy = false; this.pending = false; this.stopped = false;
        this.observer = new MutationObserver(() => this.queue());
        this.observer.observe(root, {childList:true, subtree:true});
        this.queue();
    }
    queue() {
        if (this.stopped) return;
        if (this.busy) { this.pending = true; return; }
        if (this.timer) return;
        this.timer = setTimeout(() => { this.timer = null; void this.scan(); }, 500);
    }
    clearFrame(frame, state) {
        state.observer?.disconnect();
        frame.removeEventListener('load', state.load);
        for (const [node, record] of state.nodes) {
            if (node.nodeValue === record.shown) node.nodeValue = record.raw;
        }
        state.nodes.clear(); this.frames.delete(frame);
    }
    reset() {
        this.epoch++; this.cache.clear(); this.failed.clear();
        for (const [frame, state] of this.frames) this.clearFrame(frame, state);
        this.queue();
    }
    destroy() {
        this.stopped = true; this.epoch++; clearTimeout(this.timer);
        this.observer.disconnect();
        for (const [frame, state] of this.frames) this.clearFrame(frame, state);
    }
    discover() {
        for (const [frame, state] of this.frames) {
            if (!frame.isConnected || !this.enabled() || !this.eligible(frame)) this.clearFrame(frame, state);
        }
        if (!this.enabled()) return;
        for (const frame of this.root.querySelectorAll('.mes .mes_text .TH-render iframe')) {
            if (!this.eligible(frame)) continue;
            let state = this.frames.get(frame);
            if (!state) {
                state = {doc:null, nodes:new Map(), observer:null, load:() => this.queue()};
                this.frames.set(frame,state); frame.addEventListener('load', state.load);
            }
            let doc;
            try { doc = frame.contentDocument; } catch { continue; }
            if (!doc?.body) {
                if (!state.warned && frame.getAttribute('srcdoc')) {
                    state.warned = true;
                    this.onError(new Error('Tavern Helper iframe document is inaccessible or not ready; display translation requires same-origin access.'));
                }
                continue;
            }
            if (doc === state.doc) continue;
            state.observer?.disconnect(); state.nodes.clear(); state.doc = doc;
            state.observer = new MutationObserver(() => this.queue());
            state.observer.observe(doc.body, {childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['hidden','style','class','open']});
        }
    }
    collect() {
        const refs = [];
        for (const [frame, state] of this.frames) {
            const doc = state.doc;
            if (!doc?.body || !this.eligible(frame)) continue;
            for (const [node, record] of state.nodes) {
                if (!node.isConnected || node.nodeValue !== record.shown) state.nodes.delete(node);
            }
            const walker = doc.createTreeWalker(doc.body, 4);
            let node;
            while ((node = walker.nextNode())) {
                if (state.nodes.has(node)) continue;
                const parent = node.parentElement, raw = node.nodeValue || '', key = raw.trim();
                if (!key || !parent || parent.closest('script,style,code,pre,textarea,input,select,button,[contenteditable],svg,[hidden],[aria-hidden="true"]')) continue;
                if (!/[\u3400-\u9fff\u3040-\u30ff]/u.test(key)) continue;
                if (key.length > 6000 || !parent.getClientRects().length) continue;
                const style = doc.defaultView?.getComputedStyle(parent);
                if (style?.visibility === 'hidden' || style?.display === 'none') continue;
                refs.push({frame,state,node,raw,key});
            }
        }
        return refs;
    }
    apply(ref, translated) {
        if (!translated || translated === ref.key || this.frames.get(ref.frame) !== ref.state || !ref.node.isConnected || ref.node.nodeValue !== ref.raw || !this.eligible(ref.frame)) return;
        const shown = replaceText(ref.raw, translated);
        ref.state.nodes.set(ref.node,{raw:ref.raw,shown}); ref.node.nodeValue = shown;
    }
    async scan() {
        if (this.stopped || this.busy) return;
        this.busy = true;
        const epoch = this.epoch, scope = this.scope();
        const current = () => !this.stopped && this.enabled() && this.epoch === epoch && this.scope() === scope;
        try {
            this.discover();
            if (!current()) return;
            const refs = this.collect();
            const keys = [...new Set(refs.map(r=>r.key))];
            for (const r of refs) this.apply(r, this.cache.get(scope+'\0'+r.key));
            const missing = keys.filter(k=>!this.cache.has(scope+'\0'+k) && (this.failed.get(scope+'\0'+k)||0)<2);
            for (const batch of splitStatusBatch(missing)) {
                if (!current()) return;
                let result = new Map();
                try { result = parseStatusBatch(await this.translate(batch), batch.length); }
                catch (error) { this.onError(error); }
                if (!current()) return;
                for (let i=0;i<batch.length;i++) {
                    const k = scope+'\0'+batch[i], value = result.get(i);
                    if (value) this.cache.set(k,value);
                    else this.failed.set(k,(this.failed.get(k)||0)+1);
                }
                for (const r of refs) this.apply(r,this.cache.get(scope+'\0'+r.key));
                while (this.cache.size>2500) this.cache.delete(this.cache.keys().next().value);
            }
            if (missing.length) this.queue();
        } catch (error) { this.onError(error); }
        finally { this.busy = false; if (this.pending) { this.pending = false; this.queue(); } }
    }
}
