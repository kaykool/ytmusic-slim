import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXT_DIR = path.resolve(fileURLToPath(new URL('../extension/', import.meta.url)));
export const INJECT_SRC = fs.readFileSync(path.join(EXT_DIR, 'inject.js'), 'utf8');
export const flush = () => new Promise((r) => queueMicrotask(() => queueMicrotask(r)));

const SEL_CACHE = new Map();
function parseSelector(sel) {
  let groups = SEL_CACHE.get(sel);
  if (groups) return groups;
  groups = sel.split(',').map((part) =>
    part.trim().split(/\s+/).filter(Boolean).map((text) => {
      const m = { tag: null, id: null, classes: [] }, re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)/g;
      for (let match; (match = re.exec(text)); ) {
        if (match[1]) m.tag = match[1].toUpperCase();
        else if (match[2]) m.id = match[2];
        else m.classes.push(match[3]);
      }
      return m;
    })
  );
  SEL_CACHE.set(sel, groups);
  return groups;
}

function matchesCompound(el, c) {
  if ((c.tag && el.tagName !== c.tag) || (c.id && el.id !== c.id)) return false;
  for (const cls of c.classes) if (!String(el.className || '').split(/\s+/).includes(cls)) return false;
  return true;
}

function matchesChain(el, chain) {
  let i = chain.length - 1;
  if (i < 0 || !matchesCompound(el, chain[i])) return false;
  i--;
  for (let n = el.parentElement; i >= 0 && n; n = n.parentElement) if (matchesCompound(n, chain[i])) i--;
  return i < 0;
}

const isDescendant = (node, anc) => { for (let n = node; n; n = n.parentElement) if (n === anc) return true; return false; };

function syncSubtree(node, owner, attach) {
  if (attach) {
    node.owner = owner;
    if (owner) {
      if (node.id) owner.byId.set(node.id, node);
      let list = owner.byTag.get(node.tagName);
      if (!list) owner.byTag.set(node.tagName, (list = []));
      list.push(node);
    }
  } else {
    if (owner) {
      if (node.id && owner.byId.get(node.id) === node) owner.byId.delete(node.id);
      const list = owner.byTag.get(node.tagName), idx = list ? list.indexOf(node) : -1;
      if (idx >= 0) list.splice(idx, 1);
    }
    node.owner = null;
  }
  for (const c of node.children) syncSubtree(c, owner, attach);
}

export class El extends EventTarget {
  constructor(tagName, { id = '', className = '', owner = null } = {}) {
    super();
    Object.assign(this, { nodeType: 1, tagName: tagName.toUpperCase(), id, className, attributes: new Map(), children: [], parentElement: null, owner });
    if (id) this.attributes.set('id', id);
  }
  get firstElementChild() { return this.children[0] || null; }
  get isConnected() {
    const root = this.owner?.rootEl;
    if (!root) return false;
    for (let n = this; n; n = n.parentElement) if (n === root) return true;
    return false;
  }
  setAttribute(name, value) {
    const v = String(value);
    if (name === 'id') {
      if (this.owner && this.id && this.owner.byId.get(this.id) === this) this.owner.byId.delete(this.id);
      this.id = v;
      if (this.owner && v && this.isConnected) this.owner.byId.set(v, this);
    }
    this.attributes.set(name, v);
    this.owner?._mutated(this, name);
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) {
    if (name === 'id' && this.owner && this.id && this.owner.byId.get(this.id) === this) { this.owner.byId.delete(this.id); this.id = ''; }
    this.attributes.delete(name);
    this.owner?._mutated(this, name);
  }
  appendChild(child) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    syncSubtree(child, this.owner, Boolean(this.owner));
    this.children.push(child);
    this.owner?._childList(this, [child], []);
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i < 0) return child;
    this.children.splice(i, 1);
    const owner = this.owner;
    child.parentElement = null;
    syncSubtree(child, owner, false);
    owner?._childList(this, [], [child]);
    return child;
  }
  matches(sel) { return parseSelector(sel).some((chain) => matchesChain(this, chain)); }
  querySelector(sel) {
    const groups = parseSelector(sel);
    const walk = (n) => {
      for (const c of n.children) {
        for (const ch of groups) if (matchesChain(c, ch)) return c;
        const hit = walk(c);
        if (hit) return hit;
      }
      return null;
    };
    return walk(this);
  }
  querySelectorAll(sel) {
    const groups = parseSelector(sel), seen = new Set();
    const walk = (n) => { for (const c of n.children) { for (const ch of groups) if (matchesChain(c, ch)) { seen.add(c); break; } walk(c); } };
    walk(this);
    return [...seen];
  }
}

class Img extends El {
  constructor(opts) { super('img', opts); this.naturalWidth = 0; this.naturalHeight = 0; }
  get src() {
    const raw = this.getAttribute('src');
    if (raw === null || raw === '') return this.owner ? this.owner.url : '';
    if (/^(data|blob|https?):/i.test(raw)) return raw;
    try { return new URL(raw, this.owner ? this.owner.url : 'https://music.youtube.com/').href; } catch { return raw; }
  }
  set src(v) { this.setAttribute('src', String(v)); }
  get currentSrc() { return this.src; }
}

class MutationObserverShim {
  static instances = [];
  constructor(cb) { Object.assign(this, { cb, targets: [], disconnected: false, _queue: [], _scheduled: false }); MutationObserverShim.instances.push(this); }
  observe(target, opts = {}) { this.disconnected = false; this.targets.push({ target, opts }); }
  disconnect() { this.disconnected = true; this.targets = []; this._queue = []; }
  takeRecords() { const q = this._queue; this._queue = []; return q; }
  _enqueue(rec) {
    this._queue.push(rec);
    if (this._scheduled) return;
    this._scheduled = true;
    queueMicrotask(() => {
      this._scheduled = false;
      if (this.disconnected || !this._queue.length) return;
      const batch = this._queue;
      this._queue = [];
      this.cb(batch, this);
    });
  }
}

class SourceBuffer extends EventTarget {
  constructor(ms, type) { super(); Object.assign(this, { mediaSource: ms, type, updating: false, mode: 'segments', timestampOffset: 0, appendWindowStart: 0, appendWindowEnd: Infinity, trackDefaults: null }); }
  get buffered() { return { length: 0, start: () => 0, end: () => 0 }; }
  appendBuffer() {} remove() {} abort() {} changeType() {}
}

class MediaSource {
  constructor() { this.sourceBuffers = []; this.readyState = 'open'; }
  addSourceBuffer(type) { const sb = new SourceBuffer(this, type); this.sourceBuffers.push(sb); return sb; }
  removeSourceBuffer(sb) {
    if (!(sb instanceof SourceBuffer)) throw new TypeError('parameter 1 is not of type SourceBuffer');
    const i = this.sourceBuffers.indexOf(sb);
    if (i >= 0) this.sourceBuffers.splice(i, 1);
  }
  static isTypeSupported() { return true; }
}

export function runInject({ url = 'https://music.youtube.com/watch?v=TEST', readyState = 'loading', nodes = {}, build = null, documentElement = undefined } = {}) {
  const registry = new Map(), listeners = [], timers = [], clearedTimers = [], observers = [];
  class ScopedObserver extends MutationObserverShim { constructor(cb) { super(cb); observers.push(this); } }
  const notify = (match, makeRec) => {
    for (const obs of observers) if (!obs.disconnected) for (const t of obs.targets) if (match(t)) obs._enqueue(makeRec());
  };
  const owner = {
    url, rootEl: null, byId: new Map(), byTag: new Map(), _observers: observers,
    _mutated: (el, name) => notify(({ target, opts }) => opts.attributes && (!opts.attributeFilter || opts.attributeFilter.includes(name)) && (target === el || (opts.subtree && isDescendant(el, target))), () => ({ target: el, attributeName: name, type: 'attributes', addedNodes: [], removedNodes: [] })),
    _childList: (parent, addedNodes, removedNodes) => notify(({ target, opts }) => opts.childList && (target === parent || (opts.subtree && isDescendant(parent, target))), () => ({ target: parent, attributeName: null, type: 'childList', addedNodes, removedNodes }))
  };
  const html = documentElement === null ? null : new El('html', { owner }), body = new El('body', { owner });
  owner.rootEl = html;
  if (html) { owner.byTag.set('HTML', [html]); html.appendChild(body); }
  for (const [k, el] of Object.entries(nodes)) if (el) { registry.set(k, el); if (!el.parentElement) body.appendChild(el); }
  if (build) build({ html, body, registry });

  const document = {
    documentElement: html, body, readyState, url, _listeners: listeners,
    _emit: (type) => { for (const l of listeners.filter((x) => x.type === type)) l.fn({ type, target: document }); },
    _fireDomContentLoaded: () => { document.readyState = 'interactive'; document._emit('DOMContentLoaded'); },
    addEventListener(type, fn, opts) {
      const wrapped = opts?.once ? (ev) => { document.removeEventListener(type, wrapped); return fn(ev); } : fn;
      listeners.push({ type, fn: wrapped, orig: fn });
    },
    removeEventListener(type, fn) { const i = listeners.findIndex((l) => l.type === type && (l.fn === fn || l.orig === fn)); if (i >= 0) listeners.splice(i, 1); },
    getElementById: (id) => owner.byId.get(id) || null,
    getElementsByTagName: (tag) => owner.byTag.get(String(tag).toUpperCase()) || [],
    querySelector: (sel) => (html ? html.querySelector(sel) : null),
    querySelectorAll: (sel) => (html ? html.querySelectorAll(sel) : [])
  };

  const context = {
    document, MediaSource, SourceBuffer, EventTarget, Event, DOMException, queueMicrotask, MutationObserver: ScopedObserver,
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); timers.push(id); return id; },
    clearTimeout: (id) => { clearedTimers.push(id); return clearTimeout(id); },
    console, Object, Array, JSON, Math, String, Number, Boolean, Error, TypeError, Symbol, WeakMap, WeakSet, Map, Set, Promise
  };
  context.window = context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(INJECT_SRC, context, { filename: 'inject.js' });
  return { context, document, html, body, registry, listeners, timers, clearedTimers, owner, observers, reinject: () => vm.runInContext(INJECT_SRC, context, { filename: 'inject.js' }) };
}

export function makeSongImageNodes({ barSrc = null, mainSrc = null, barExists = true, mainExists = true } = {}) {
  const songImage = new El('div', { id: 'song-image' }), thumbnail = new El('yt-img-shadow', { id: 'thumbnail' }), mainImg = new Img({ id: 'img' });
  if (mainSrc !== null) mainImg.attributes.set('src', mainSrc);
  songImage.appendChild(thumbnail); thumbnail.appendChild(mainImg);
  const playerBar = new El('ytmusic-player-bar'), wrapper = new El('div', { className: 'thumbnail-image-wrapper' }), barImg = new Img({ className: 'image' });
  if (barSrc !== null) barImg.attributes.set('src', barSrc);
  playerBar.appendChild(wrapper); wrapper.appendChild(barImg);
  const nodes = {};
  if (mainExists) nodes.songImage = songImage;
  if (barExists) nodes.playerBar = playerBar;
  return { nodes, mainImg, barImg, songImage, playerBar, wrapper };
}

export { MutationObserverShim, Img, El as ElementShim, MediaSource, SourceBuffer };
export const mutationObservers = () => MutationObserverShim.instances;
export const resetObservers = () => { MutationObserverShim.instances = []; };
