// Minimal DOM + media shim so the UNMODIFIED extension/inject.js can be executed
// under Bun and asserted against. No browser, no dependencies.
//
// Only the surface inject.js actually uses is implemented. Where the real browser
// has a surprising behaviour that the extension depends on, the shim reproduces
// that behaviour deliberately, and the comment says so:
//
//   * `img.src` for an <img> whose src attribute is the empty string resolves to
//     the DOCUMENT URL, not to "". Writing `mainImg.src = barImg.src` while the
//     bar image still has src="" therefore copies the page URL. That is the root
//     cause of the blank-album-art bug this suite guards, so the shim models it
//     exactly (verified in Brave: src="" reports "https://music.youtube.com/").
//
// The tree is a real tree: elements are appended to <html>, and querySelector
// walks it. MutationObserver therefore sees the same tree relationships the
// extension relies on, rather than a lookup table that would make the observers
// untestable.
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXT_DIR = path.resolve(fileURLToPath(new URL('../extension/', import.meta.url)));
export const INJECT_SRC = fs.readFileSync(path.join(EXT_DIR, 'inject.js'), 'utf8');

// --- selector engine: compound selectors (tag#id.class) joined by descendant
// combinators. That is the entire language the extension uses.
function parseCompound(text) {
  const m = { tag: null, id: null, classes: [] };
  const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)/g;
  let match;
  while ((match = re.exec(text))) {
    if (match[1]) m.tag = match[1].toUpperCase();
    else if (match[2]) m.id = match[2];
    else m.classes.push(match[3]);
  }
  return m;
}

function parseSelector(sel) {
  return sel
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(parseCompound);
}

function matchesCompound(el, c) {
  if (c.tag && el.tagName !== c.tag) return false;
  if (c.id && el.id !== c.id) return false;
  for (const cls of c.classes) {
    if (!String(el.className || '').split(/\s+/).includes(cls)) return false;
  }
  return true;
}

function matchesChain(el, chain) {
  // Rightmost compound must match el; each earlier one must match an ancestor.
  let i = chain.length - 1;
  if (!matchesCompound(el, chain[i])) return false;
  i--;
  let node = el.parentElement;
  while (i >= 0 && node) {
    if (matchesCompound(node, chain[i])) i--;
    node = node.parentElement;
  }
  return i < 0;
}

export class El extends EventTarget {
  constructor(tagName, { id = '', className = '', owner = null } = {}) {
    super();
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.className = className;
    this.attributes = new Map();
    this.children = [];
    this.parentElement = null;
    this.owner = owner;
    if (id) this.attributes.set('id', id);
  }

  setAttribute(name, value) {
    const old = this.attributes.has(name) ? this.attributes.get(name) : null;
    const v = String(value);
    this.attributes.set(name, v);
    if (this.owner) this.owner._mutated(this, name);
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (this.owner) this.owner._mutated(this, name);
  }

  appendChild(child) {
    child.parentElement = this;
    // Ownership must reach the whole subtree, not just the direct child: a nested
    // <img> has to know the document URL, and its attribute writes have to reach
    // observers attached to an ancestor.
    adopt(child, this.owner);
    this.children.push(child);
    if (this.owner) this.owner._childAdded(child);
    return child;
  }

  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.parentElement = null;
    adopt(child, null);
    if (this.owner) this.owner._childAdded(child);
    return child;
  }

  matches(sel) {
    return matchesChain(this, parseSelector(sel));
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }

  querySelectorAll(sel) {
    const groups = sel.split(',').map(parseSelector);
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        for (const chain of groups) {
          if (matchesChain(child, chain) && !out.includes(child)) out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

// Faithful <img>: src resolves against the document URL when the attribute is empty.
class Img extends El {
  constructor(opts) {
    super('img', opts);
    this.naturalWidth = 0;
    this.naturalHeight = 0;
  }

  get src() {
    const raw = this.getAttribute('src');
    if (raw === null || raw === '') return this.owner ? this.owner.url : '';
    if (/^(data|blob|https?):/.test(raw)) return raw;
    try {
      return new URL(raw, this.owner ? this.owner.url : 'https://music.youtube.com/').href;
    } catch {
      return raw;
    }
  }

  set src(v) {
    this.setAttribute('src', String(v));
  }

  get currentSrc() {
    return this.src;
  }
}

class MutationRecordLike {
  constructor(target, attributeName, added) {
    this.target = target;
    this.attributeName = attributeName || null;
    this.type = attributeName ? 'attributes' : 'childList';
    this.addedNodes = added ? [added] : [];
    this.removedNodes = [];
  }
}

class MutationObserverShim {
  static instances = [];
  constructor(cb) {
    this.cb = cb;
    this.targets = [];
    this.disconnected = false;
    MutationObserverShim.instances.push(this);
  }
  observe(target, opts = {}) {
    this.targets.push({ target, opts });
  }
  disconnect() {
    this.disconnected = true;
    this.targets = [];
  }
  takeRecords() {
    return [];
  }
}

export class MediaSourceShim {
  constructor() {
    this.sourceBuffers = [];
    this.readyState = 'open';
  }
  addSourceBuffer(type) {
    const sb = new SourceBufferShim(this, type);
    this.sourceBuffers.push(sb);
    return sb;
  }
  static isTypeSupported() {
    return true;
  }
}

export class SourceBufferShim extends EventTarget {
  constructor(ms, type) {
    super();
    this.mediaSource = ms;
    this.type = type;
    this.updating = false;
    this.mode = 'segments';
    this.timestampOffset = 0;
    this.appendWindowStart = 0;
    this.appendWindowEnd = Infinity;
    this.trackDefaults = null;
  }
  get buffered() {
    return { length: 0, start: () => 0, end: () => 0 };
  }
  appendBuffer() {}
  remove() {}
  abort() {}
  changeType() {}
}

export function runInject({
  url = 'https://music.youtube.com/watch?v=TEST',
  readyState = 'loading',
  nodes = {},
  build = null,
} = {}) {
  const registry = new Map();
  const listeners = [];
  const timers = [];
  let root = null;

  const owner = {
    url,
    _observers: MutationObserverShim.instances,
    _mutated(el, name) {
      for (const obs of MutationObserverShim.instances) {
        if (obs.disconnected) continue;
        for (const { target, opts } of obs.targets) {
          if (!opts.attributes) continue;
          const filter = opts.attributeFilter;
          if (filter && !filter.includes(name)) continue;
          if (target === el || (opts.subtree && isDescendant(el, target))) {
            obs.cb([new MutationRecordLike(el, name)], obs);
          }
        }
      }
    },
    _childAdded(node) {
      for (const obs of MutationObserverShim.instances) {
        if (obs.disconnected) continue;
        for (const { target, opts } of obs.targets) {
          if (!opts.childList) continue;
          if (target === node.parentElement || (opts.subtree && isDescendant(node.parentElement, target))) {
            obs.cb([new MutationRecordLike(node.parentElement, null, node)], obs);
          }
        }
      }
    },
  };
  root = owner;

  const html = new El('html', { owner });
  const body = new El('body', { owner });
  html.appendChild(body);

  // Attach any declared nodes into the real tree.
  for (const [key, el] of Object.entries(nodes)) {
    if (!el) continue;
    registry.set(key, el);
    if (el.parentElement) continue;
    // Hang off <body> unless the selector implies a nesting the caller built itself.
    body.appendChild(el);
  }
  if (build) build({ html, body, registry });

  const document = {
    documentElement: html,
    body,
    readyState,
    url,
    _listeners: listeners,
    _emit(type) {
      for (const l of listeners.filter((l) => l.type === type)) l.fn({ type, target: document });
    },
    _fireDomContentLoaded() {
      document.readyState = 'interactive';
      document._emit('DOMContentLoaded');
    },
    addEventListener(type, fn) {
      listeners.push({ type, fn });
    },
    removeEventListener(type, fn) {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    querySelector(sel) {
      return html.querySelector(sel);
    },
    querySelectorAll(sel) {
      return html.querySelectorAll(sel);
    },
  };

  const context = {
    document,
    MediaSource: MediaSourceShim,
    SourceBuffer: SourceBufferShim,
    EventTarget,
    Event,
    queueMicrotask,
    MutationObserver: MutationObserverShim,
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      timers.push(id);
      return id;
    },
    clearTimeout,
    console,
    Object, Array, JSON, Math, String, Number, Boolean, Error, TypeError,
    Symbol, WeakMap, WeakSet, Map, Set, Promise,
  };
  context.window = context;
  context.globalThis = context;

  vm.createContext(context);
  vm.runInContext(INJECT_SRC, context, { filename: 'inject.js' });

  return { context, document, html, body, registry, listeners, timers, owner };
}

// Builds the song-image / player-bar pair the extension syncs between.
export function makeSongImageNodes({ barSrc = null, mainSrc = null, barExists = true, mainExists = true } = {}) {
  const songImage = new El('div', { id: 'song-image' });
  const thumbnail = new El('yt-img-shadow', { id: 'thumbnail' });
  const mainImg = new Img({ id: 'img' });
  if (mainSrc !== null) mainImg.attributes.set('src', mainSrc);
  songImage.appendChild(thumbnail);
  thumbnail.appendChild(mainImg);

  const playerBar = new El('ytmusic-player-bar');
  const wrapper = new El('div', { className: 'thumbnail-image-wrapper' });
  const barImg = new Img({ className: 'image' });
  if (barSrc !== null) barImg.attributes.set('src', barSrc);
  playerBar.appendChild(wrapper);
  wrapper.appendChild(barImg);

  const nodes = {};
  if (mainExists) nodes.songImage = songImage;
  if (barExists) nodes.playerBar = playerBar;
  return { nodes, mainImg, barImg, songImage, playerBar, wrapper };
}

function isDescendant(node, ancestor) {
  let n = node;
  while (n) {
    if (n === ancestor) return true;
    n = n.parentElement;
  }
  return false;
}

// Recursively point a subtree at the document owner so `.src` resolution and
// mutation fan-out work at any depth.
function adopt(node, owner) {
  node.owner = owner;
  for (const child of node.children) adopt(child, owner);
}

export { MutationObserverShim, Img, El as ElementShim };
export const mutationObservers = () => MutationObserverShim.instances;
export const resetObservers = () => {
  MutationObserverShim.instances = [];
};
