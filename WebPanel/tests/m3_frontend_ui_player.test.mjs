import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

// 1. Isolated backend storage & server environment (never touches WebPanel/data/adtv.db)
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adtv-m3-test-'));
const dataDir = path.join(tmpRoot, 'data');
const socialFile = path.join(tmpRoot, 'social-links.json');
const bundleOutDir = path.join(tmpRoot, 'bundles');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(bundleOutDir, { recursive: true });

process.env.DATA_DIR = dataDir;
process.env.SOCIAL_LINKS_FILE = socialFile;
process.env.ALERT_MAIL_TRANSPORT = 'memory';
process.env.ADTV_NO_LISTEN = '1';
delete process.env.GOOGLE_DRIVE_CONFIG;

const dbModule = await import('../server/db.mjs');
const serverModule = await import('../server/index.mjs');
const mailerModule = await import('../server/alerts/mailer.mjs');

const { ensureDb, closeDb, getDevice, getPlaylistWithItems } = dbModule;
const { startServer, stopServer, setAlertMailer } = serverModule;
const { createMemoryMailer } = mailerModule;

const memoryMailer = createMemoryMailer({ mode: 'memory', isConfigured: true });
let baseUrl = '';
let adminToken = '';

// 2. Minimal Node DOM Shim compatible with React 19 createRoot + flushSync + HTML5 DnD
function installDomShim() {
  const noop = () => {};

  class FakeStyle {
    constructor() {
      this._props = new Map();
    }
    setProperty(k, v) {
      this._props.set(String(k), String(v));
    }
    removeProperty(k) {
      this._props.delete(String(k));
    }
    getPropertyValue(k) {
      return this._props.get(String(k)) || '';
    }
  }

  class FakeClassList {
    constructor(el) {
      this.el = el;
    }
    _list() {
      return (this.el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    }
    add(...tokens) {
      const s = new Set(this._list());
      for (const t of tokens) if (t) s.add(t);
      this.el.setAttribute('class', [...s].join(' '));
    }
    remove(...tokens) {
      const rm = new Set(tokens);
      const next = this._list().filter((t) => !rm.has(t));
      this.el.setAttribute('class', next.join(' '));
    }
    contains(t) {
      return this._list().includes(t);
    }
  }

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.defaultPrevented = false;
      this.propagationStopped = false;
      this.target = null;
      this.currentTarget = null;
      this.dataTransfer = init.dataTransfer || null;
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
    stopPropagation() {
      this.propagationStopped = true;
    }
  }

  class FakeDataTransfer {
    constructor() {
      this._map = new Map();
      this.effectAllowed = 'all';
      this.dropEffect = 'none';
      this.files = [];
    }
    setData(type, val) {
      this._map.set(String(type), String(val));
    }
    getData(type) {
      return this._map.get(String(type)) || '';
    }
    clearData(type) {
      if (type) this._map.delete(String(type));
      else this._map.clear();
    }
  }

  class FakeNode {
    constructor(nodeType, nodeName) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.parentNode = null;
      this.childNodes = [];
      this.ownerDocument = null;
      this._listeners = new Map();
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] || null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] || null : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    appendChild(child) {
      return this.insertBefore(child, null);
    }
    insertBefore(child, ref) {
      if (child.nodeType === 11) {
        const fragChildren = [...child.childNodes];
        for (const fc of fragChildren) this.insertBefore(fc, ref);
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.ownerDocument = this.ownerDocument || (this.nodeType === 9 ? this : null);
      if (ref) {
        const idx = this.childNodes.indexOf(ref);
        if (idx >= 0) this.childNodes.splice(idx, 0, child);
        else this.childNodes.push(child);
      } else {
        this.childNodes.push(child);
      }
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChild(newChild, oldChild) {
      this.insertBefore(newChild, oldChild);
      this.removeChild(oldChild);
      return oldChild;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    dispatchEvent(event) {
      if (!event.target) event.target = this;
      let cur = this;
      while (cur) {
        event.currentTarget = cur;
        const set = cur._listeners.get(event.type);
        if (set) {
          for (const fn of [...set]) {
            fn.call(cur, event);
          }
        }
        if (event.propagationStopped || !event.bubbles) break;
        cur = cur.parentNode;
      }
      return !event.defaultPrevented;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.nodeType === 3 || this.nodeType === 8) return this.nodeValue || '';
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      if (this.nodeType === 3 || this.nodeType === 8) {
        this.nodeValue = String(v ?? '');
        return;
      }
      this.childNodes = [];
      if (v !== null && v !== undefined && String(v) !== '') {
        const t = doc.createTextNode(String(v));
        this.appendChild(t);
      }
    }
  }

  class FakeText extends FakeNode {
    constructor(text) {
      super(3, '#text');
      this.nodeValue = String(text ?? '');
    }
    get data() {
      return this.nodeValue;
    }
    set data(v) {
      this.nodeValue = String(v ?? '');
    }
  }

  class FakeComment extends FakeNode {
    constructor(text) {
      super(8, '#comment');
      this.nodeValue = String(text ?? '');
    }
  }

  class FakeDocumentFragment extends FakeNode {
    constructor() {
      super(11, '#document-fragment');
    }
  }

  class FakeElement extends FakeNode {
    constructor(tagName) {
      super(1, String(tagName).toUpperCase());
      this.tagName = this.nodeName;
      this.attributes = new Map();
      this.style = new FakeStyle();
      this.classList = new FakeClassList(this);
      this.namespaceURI = 'http://www.w3.org/1999/xhtml';
      this.disabled = false;
      this.draggable = false;
      this.tabIndex = 0;
      this.oninput = null;
      this.onchange = null;
      this.onsubmit = null;
      this.ondragstart = null;
      this.ondragover = null;
      this.ondrop = null;
    }
    get id() {
      return this.getAttribute('id') || '';
    }
    set id(v) {
      this.setAttribute('id', v);
    }
    get className() {
      return this.getAttribute('class') || '';
    }
    set className(v) {
      this.setAttribute('class', v);
    }
    setAttribute(name, value) {
      const k = String(name);
      const val = String(value);
      this.attributes.set(k, val);
      if (k === 'disabled') this.disabled = true;
      if (k === 'draggable') this.draggable = val !== 'false';
    }
    setAttributeNS(_ns, name, value) {
      this.setAttribute(name, value);
    }
    getAttribute(name) {
      return this.attributes.has(String(name)) ? this.attributes.get(String(name)) : null;
    }
    hasAttribute(name) {
      return this.attributes.has(String(name));
    }
    removeAttribute(name) {
      const k = String(name);
      this.attributes.delete(k);
      if (k === 'disabled') this.disabled = false;
      if (k === 'draggable') this.draggable = false;
    }
    removeAttributeNS(_ns, name) {
      this.removeAttribute(name);
    }
    set innerHTML(html) {
      this.childNodes = [];
      if (html) this.appendChild(doc.createTextNode(String(html)));
    }
    get innerHTML() {
      return this.textContent;
    }
    focus() {
      doc.activeElement = this;
    }
    blur() {
      if (doc.activeElement === this) doc.activeElement = doc.body;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }));
      if (this.tagName === 'BUTTON' && (this.getAttribute('type') || 'submit') === 'submit') {
        let cur = this.parentNode;
        while (cur && cur.tagName !== 'FORM') cur = cur.parentNode;
        if (cur) cur.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
      }
      if (this.tagName === 'INPUT' && this.getAttribute('type') === 'checkbox') {
        this.checked = !this.checked;
        this.dispatchEvent(new FakeEvent('change', { bubbles: true, cancelable: true }));
      }
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1920, height: 1080, right: 1920, bottom: 1080 };
    }
    querySelectorAll(selector) {
      return queryAll(this, selector);
    }
    querySelector(selector) {
      return queryAll(this, selector)[0] || null;
    }
  }

  class FakeHTMLElement extends FakeElement {}
  class FakeSVGElement extends FakeElement {
    constructor(tagName) {
      super(tagName);
      this.namespaceURI = 'http://www.w3.org/2000/svg';
    }
  }

  class FakeHTMLInputElement extends FakeHTMLElement {
    constructor() {
      super('input');
      this._value = '';
      this._checked = false;
      this.files = [];
    }
    get type() {
      return this.getAttribute('type') || 'text';
    }
    set type(v) {
      this.setAttribute('type', v);
    }
    get value() {
      return this._value;
    }
    set value(v) {
      this._value = String(v ?? '');
    }
    get checked() {
      return this._checked;
    }
    set checked(v) {
      this._checked = Boolean(v);
    }
    setAttribute(name, value) {
      super.setAttribute(name, value);
      if (name === 'value') this._value = String(value);
      if (name === 'checked') this._checked = true;
    }
  }

  class FakeHTMLTextAreaElement extends FakeHTMLElement {
    constructor() {
      super('textarea');
      this._value = '';
    }
    get value() {
      return this._value;
    }
    set value(v) {
      this._value = String(v ?? '');
    }
  }

  class FakeHTMLOptionElement extends FakeHTMLElement {
    constructor() {
      super('option');
      this._selected = false;
    }
    get value() {
      return this.getAttribute('value') ?? this.textContent;
    }
    set value(v) {
      this.setAttribute('value', v);
    }
    get selected() {
      return this._selected;
    }
    set selected(v) {
      this._selected = Boolean(v);
    }
  }

  class FakeHTMLSelectElement extends FakeHTMLElement {
    constructor() {
      super('select');
      this._value = '';
    }
    get options() {
      const opts = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c.tagName === 'OPTION') opts.push(c);
          walk(c);
        }
      };
      walk(this);
      return opts;
    }
    get value() {
      const selected = this.options.find((o) => o.selected);
      if (selected) return selected.value;
      return this._value || this.options[0]?.value || '';
    }
    set value(v) {
      const str = String(v ?? '');
      this._value = str;
      for (const o of this.options) {
        o.selected = o.value === str;
      }
    }
    get selectedIndex() {
      return this.options.findIndex((o) => o.selected);
    }
    set selectedIndex(idx) {
      this.options.forEach((o, i) => {
        o.selected = i === idx;
      });
    }
  }

  class FakeHTMLIFrameElement extends FakeHTMLElement {
    constructor() {
      super('iframe');
      this.contentDocument = null;
    }
    get src() {
      return this.getAttribute('src') || '';
    }
    set src(v) {
      this.setAttribute('src', v);
    }
  }

  class FakeHTMLMediaElement extends FakeHTMLElement {
    constructor(tag = 'video') {
      super(tag);
      this.muted = false;
      this.volume = 1;
    }
    play() {
      return Promise.resolve();
    }
    pause() {}
    load() {}
  }

  function matchesSimple(el, sel) {
    if (el.nodeType !== 1) return false;
    const attrMatch = sel.match(/^([a-zA-Z0-9_-]*)\[([^=\]*^$]+)(?:([*^$]?=)["']?([^"'\]]*)["']?)?\]$/);
    if (attrMatch) {
      const [, tag, attr, op, val] = attrMatch;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      const actual = el.getAttribute(attr);
      if (!op) return actual !== null;
      if (actual === null) return false;
      if (op === '=') return actual === val;
      if (op === '*=') return actual.includes(val);
      if (op === '^=') return actual.startsWith(val);
      if (op === '$=') return actual.endsWith(val);
      return false;
    }
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
    return el.tagName.toLowerCase() === sel.toLowerCase();
  }

  function queryAll(root, selector) {
    const parts = [];
    let cur = '';
    let bracketDepth = 0;
    for (const ch of selector.trim()) {
      if (ch === '[') bracketDepth += 1;
      else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
      if (/\s/.test(ch) && bracketDepth === 0) {
        if (cur) {
          parts.push(cur);
          cur = '';
        }
      } else {
        cur += ch;
      }
    }
    if (cur) parts.push(cur);
    const results = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (parts.length === 1) {
            if (matchesSimple(child, parts[0])) results.push(child);
          } else {
            if (matchesSimple(child, parts[parts.length - 1])) {
              let p = child.parentNode;
              let idx = parts.length - 2;
              while (p && idx >= 0) {
                if (matchesSimple(p, parts[idx])) idx -= 1;
                p = p.parentNode;
              }
              if (idx < 0) results.push(child);
            }
          }
          walk(child);
        }
      }
    };
    walk(root);
    return results;
  }

  class FakeDocument extends FakeNode {
    constructor() {
      super(9, '#document');
      this.ownerDocument = this;
      this.documentElement = new FakeHTMLElement('html');
      this.documentElement.ownerDocument = this;
      this.head = new FakeHTMLElement('head');
      this.body = new FakeHTMLElement('body');
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
      this.childNodes.push(this.documentElement);
      this.activeElement = this.body;
      this.oninput = null;
      this.onchange = null;
      this.onsubmit = null;
      this.ondragstart = null;
      this.ondragover = null;
      this.ondrop = null;
      this.defaultView = null;
    }
    createElement(tag) {
      const t = String(tag).toLowerCase();
      let el;
      if (t === 'input') el = new FakeHTMLInputElement();
      else if (t === 'textarea') el = new FakeHTMLTextAreaElement();
      else if (t === 'select') el = new FakeHTMLSelectElement();
      else if (t === 'option') el = new FakeHTMLOptionElement();
      else if (t === 'iframe') el = new FakeHTMLIFrameElement();
      else if (t === 'video' || t === 'audio') el = new FakeHTMLMediaElement(t);
      else el = new FakeHTMLElement(t);
      el.ownerDocument = this;
      return el;
    }
    createElementNS(ns, tag) {
      const el = ns && ns.includes('svg') ? new FakeSVGElement(tag) : this.createElement(tag);
      el.namespaceURI = ns;
      el.ownerDocument = this;
      return el;
    }
    createTextNode(text) {
      const t = new FakeText(text);
      t.ownerDocument = this;
      return t;
    }
    createComment(text) {
      const c = new FakeComment(text);
      c.ownerDocument = this;
      return c;
    }
    createDocumentFragment() {
      const f = new FakeDocumentFragment();
      f.ownerDocument = this;
      return f;
    }
    querySelectorAll(sel) {
      return queryAll(this.documentElement, sel);
    }
    querySelector(sel) {
      return queryAll(this.documentElement, sel)[0] || null;
    }
    getElementById(id) {
      return this.querySelector(`#${id}`);
    }
  }

  class MemoryStorage {
    constructor() {
      this.map = new Map();
    }
    get length() {
      return this.map.size;
    }
    getItem(k) {
      return this.map.has(String(k)) ? this.map.get(String(k)) : null;
    }
    setItem(k, v) {
      this.map.set(String(k), String(v));
    }
    removeItem(k) {
      this.map.delete(String(k));
    }
    clear() {
      this.map.clear();
    }
    key(i) {
      return [...this.map.keys()][i] ?? null;
    }
  }

  class MockEventSource {
    static instances = [];
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.onerror = null;
      this.closed = false;
      MockEventSource.instances.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    emit(type, payload = {}) {
      const evt = { type, data: JSON.stringify(payload) };
      for (const fn of this.listeners.get(type) || []) fn(evt);
    }
    close() {
      this.closed = true;
    }
  }

  const doc = new FakeDocument();
  const storage = new MemoryStorage();
  const locationState = {
    pathname: '/',
    search: '',
    reloadCalls: 0,
    reload() {
      this.reloadCalls += 1;
    },
  };

  const win = {
    document: doc,
    location: locationState,
    localStorage: storage,
    innerWidth: 1920,
    innerHeight: 1080,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    SVGElement: FakeSVGElement,
    HTMLInputElement: FakeHTMLInputElement,
    HTMLTextAreaElement: FakeHTMLTextAreaElement,
    HTMLSelectElement: FakeHTMLSelectElement,
    HTMLOptionElement: FakeHTMLOptionElement,
    HTMLIFrameElement: FakeHTMLIFrameElement,
    HTMLVideoElement: FakeHTMLMediaElement,
    Event: FakeEvent,
    CustomEvent: FakeEvent,
    DataTransfer: FakeDataTransfer,
    EventSource: MockEventSource,
    confirm: () => true,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    addEventListener: noop,
    removeEventListener: noop,
    AndroidKiosk: undefined,
  };
  doc.defaultView = win;

  globalThis.window = win;
  globalThis.document = doc;
  globalThis.localStorage = storage;
  globalThis.Node = FakeNode;
  globalThis.Element = FakeElement;
  globalThis.HTMLElement = FakeHTMLElement;
  globalThis.HTMLInputElement = FakeHTMLInputElement;
  globalThis.HTMLTextAreaElement = FakeHTMLTextAreaElement;
  globalThis.HTMLSelectElement = FakeHTMLSelectElement;
  globalThis.HTMLOptionElement = FakeHTMLOptionElement;
  globalThis.HTMLIFrameElement = FakeHTMLIFrameElement;
  globalThis.Event = FakeEvent;
  globalThis.DataTransfer = FakeDataTransfer;
  globalThis.EventSource = MockEventSource;
  globalThis.confirm = () => true;

  return { doc, win, storage, locationState, MockEventSource, FakeEvent, FakeDataTransfer };
}

const dom = installDomShim();
const { default: React } = await import('react');
const { default: ReactDOM } = await import('react-dom');
const { default: ReactDOMClient } = await import('react-dom/client');

// Forward relative /api/... requests in frontend code to our isolated Express server
const realFetch = globalThis.fetch;
let fetchOverride = null;
globalThis.fetch = async (input, init) => {
  if (fetchOverride) {
    return fetchOverride(input, init, realFetch);
  }
  if (typeof input === 'string' && input.startsWith('/')) {
    return realFetch(`${baseUrl}${input}`, init);
  }
  return realFetch(input, init);
};

// Compile frontend TSX modules once via esbuild for genuine React 19 rendering
const externals = ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client', 'lucide-react'];
const resolvedExternals = Object.fromEntries(externals.map((pkg) => [pkg, import.meta.resolve(pkg)]));

async function compileComponent(relSrcPath, outName) {
  const outFile = path.join(bundleOutDir, `${outName}.mjs`);
  await esbuild.build({
    entryPoints: [path.resolve(process.cwd(), relSrcPath)],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    plugins: [
      {
        name: 'resolve-externals',
        setup(build) {
          build.onResolve({ filter: /^(react(\/.*)?|react-dom(\/.*)?|lucide-react)$/ }, (args) => ({
            path: resolvedExternals[args.path],
            external: true,
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(outFile).href);
}

const activeMounts = new Set();

// Helper utilities for interacting with React 19 controlled inputs/selects/DnD
function mountComponent(element) {
  dom.doc.body.innerHTML = '';
  const container = dom.doc.createElement('div');
  dom.doc.body.appendChild(container);
  const root = ReactDOMClient.createRoot(container);
  ReactDOM.flushSync(() => {
    root.render(element);
  });
  const handle = {
    container,
    rerender(nextElement) {
      ReactDOM.flushSync(() => {
        root.render(nextElement);
      });
    },
    unmount() {
      if (!activeMounts.has(handle)) return;
      activeMounts.delete(handle);
      ReactDOM.flushSync(() => {
        root.unmount();
      });
    },
  };
  activeMounts.add(handle);
  return handle;
}

function setReactInputValue(inputEl, value) {
  const proto =
    inputEl.tagName === 'TEXTAREA'
      ? dom.win.HTMLTextAreaElement.prototype
      : inputEl.tagName === 'SELECT'
        ? dom.win.HTMLSelectElement.prototype
        : dom.win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  ReactDOM.flushSync(() => {
    setter.call(inputEl, value);
    inputEl.dispatchEvent(new dom.FakeEvent('input', { bubbles: true, cancelable: true }));
    inputEl.dispatchEvent(new dom.FakeEvent('change', { bubbles: true, cancelable: true }));
  });
}

function setReactCheckbox(inputEl, checked) {
  const setter = Object.getOwnPropertyDescriptor(dom.win.HTMLInputElement.prototype, 'checked').set;
  ReactDOM.flushSync(() => {
    setter.call(inputEl, checked);
    inputEl.dispatchEvent(new dom.FakeEvent('click', { bubbles: true, cancelable: true }));
    inputEl.dispatchEvent(new dom.FakeEvent('change', { bubbles: true, cancelable: true }));
  });
}

function clickElement(el) {
  ReactDOM.flushSync(() => {
    el.click();
  });
}

function submitForm(formEl) {
  ReactDOM.flushSync(() => {
    formEl.dispatchEvent(new dom.FakeEvent('submit', { bubbles: true, cancelable: true }));
  });
}

function findButtonByText(root, substr) {
  const target = substr.toLowerCase();
  return root.querySelectorAll('button').find((b) => b.textContent.toLowerCase().includes(target));
}

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition');
}

let AppMod;
let AdminMod;
let DashboardMod;
let MediaMod;
let PlaylistMod;
let ScreensMod;
let PlayerMod;
let ApiMod;
let LoginMod;
let ApkMod;

describe('Milestone M3 — WebPanel Frontend UI & Web Player', () => {
  before(async () => {
    await ensureDb();
    setAlertMailer(memoryMailer);
    const server = startServer({ port: 0, host: '127.0.0.1', enableMonitor: false });
    await new Promise((resolve) => {
      if (server.listening) return resolve();
      server.once('listening', resolve);
    });
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const loginRes = await realFetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: process.env.ADMIN_USERNAME || 'admin',
        password: process.env.ADMIN_PASSWORD || 'admin123',
      }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = await loginRes.json();
    adminToken = loginJson.token;
    dom.storage.setItem('adtv_admin_token', adminToken);

    [AppMod, AdminMod, DashboardMod, MediaMod, PlaylistMod, ScreensMod, PlayerMod, ApiMod, LoginMod, ApkMod] =
      await Promise.all([
        compileComponent('src/App.tsx', 'App'),
        compileComponent('src/pages/AdminPage.tsx', 'AdminPage'),
        compileComponent('src/components/DashboardTab.tsx', 'DashboardTab'),
        compileComponent('src/components/MediaTab.tsx', 'MediaTab'),
        compileComponent('src/components/PlaylistEditor.tsx', 'PlaylistEditor'),
        compileComponent('src/components/ScreensTab.tsx', 'ScreensTab'),
        compileComponent('src/pages/PlayerPage.tsx', 'PlayerPage'),
        compileComponent('src/api.ts', 'api'),
        compileComponent('src/pages/LoginPage.tsx', 'LoginPage'),
        compileComponent('src/components/ApkReleasesTab.tsx', 'ApkReleasesTab'),
      ]);
  });

  after(async () => {
    for (const h of [...activeMounts]) {
      try {
        h.unmount();
      } catch {
        // ignore
      }
    }
    fetchOverride = null;
    await stopServer();
    closeDb();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('App routing handles /player/*, /tv/*, malformed URI, and rejects /players', async () => {
    try {
      dom.storage.removeItem('adtv_admin_token');
      dom.locationState.pathname = '/players';
      let mounted = mountComponent(React.createElement(AppMod.App));
      assert.ok(mounted.container.textContent.includes('Sign In'), 'Expected /players to render LoginPage');
      mounted.unmount();

      dom.locationState.pathname = '/tv/tv%20custom';
      mounted = mountComponent(React.createElement(AppMod.App));
      assert.ok(mounted.container.textContent.includes('tv custom'));
      mounted.unmount();

      dom.locationState.pathname = '/player/%E0%A4%A';
      mounted = mountComponent(React.createElement(AppMod.App));
      assert.ok(mounted.container.textContent.includes('%E0%A4%A'));
      mounted.unmount();
    } finally {
      dom.locationState.pathname = '/';
      dom.storage.setItem('adtv_admin_token', adminToken);
    }
  });

  it('apiFetch surfaces backend error messages cleanly and supports 204/empty responses', async () => {
    fetchOverride = async () => new Response(null, { status: 204 });
    const empty = await ApiMod.apiFetch('/api/test-empty');
    assert.equal(empty, undefined);

    fetchOverride = async () =>
      new Response(JSON.stringify({ error: 'Drive quota exceeded' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      });
    await assert.rejects(() => ApiMod.apiFetch('/api/test-err'), /Drive quota exceeded/);
    fetchOverride = null;
  });

  it('F1: DashboardTab renders online, offline, registered, unregistered counts and 7-type media summary', async () => {
    // Seed 2 registered (1 online, 1 offline) and 1 unregistered screen
    await realFetch(`${baseUrl}/api/player/dash-unreg-1`);
    const regSession = await realFetch(`${baseUrl}/api/player/dash-reg-online`);
    const regJson = await regSession.json();
    await ApiMod.registerScreenByCode({
      registrationCode: regJson.registrationCode,
      name: 'Lobby Online',
    });
    await realFetch(`${baseUrl}/api/devices/dash-reg-online/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolution: '1920x1080' }),
    });
    await ApiMod.createDevice({ id: 'dash-reg-offline', name: 'Cafe Offline' });

    const dash = await ApiMod.fetchDashboard();
    assert.ok(dash.stats.total >= 3);
    assert.ok(dash.stats.online >= 1);
    assert.ok(dash.stats.offline >= 2);
    assert.ok(dash.stats.registered >= 2);
    assert.ok(dash.stats.unregistered >= 1);

    const media = [
      { id: 'm1', title: 'Img', type: 'image', url: '/1.png', filename: null, mime_type: null, size_bytes: 10, created_at: 1 },
      { id: 'm2', title: 'Vid', type: 'video', url: '/2.mp4', filename: null, mime_type: null, size_bytes: 10, created_at: 2 },
      { id: 'm3', title: 'Doc', type: 'document', url: '/3.pdf', filename: null, mime_type: 'application/pdf', size_bytes: 10, created_at: 3 },
      { id: 'm4', title: 'Web', type: 'web', url: 'https://example.com', filename: null, mime_type: null, size_bytes: 0, created_at: 4 },
      { id: 'm5', title: 'YT', type: 'youtube', url: 'https://youtube.com/watch?v=dQw4w9WgXcQ', filename: null, mime_type: null, size_bytes: 0, created_at: 5 },
      { id: 'm6', title: 'TT', type: 'tiktok', url: 'https://www.tiktok.com/@a/video/123', filename: null, mime_type: null, size_bytes: 0, created_at: 6 },
      { id: 'm7', title: 'IG', type: 'instagram', url: 'https://www.instagram.com/reel/XYZ/', filename: null, mime_type: null, size_bytes: 0, created_at: 7 },
    ];

    const mounted = mountComponent(
      React.createElement(DashboardMod.DashboardTab, {
        devices: dash.devices,
        stats: dash.stats,
        playlists: [],
        media,
        apks: [],
        onNavigate: () => {},
        onRefresh: () => {},
        onToast: () => {},
      })
    );

    assert.equal(
      mounted.container.querySelector('[data-testid="dashboard-total-screens"]').textContent,
      String(dash.stats.total)
    );
    assert.equal(
      mounted.container.querySelector('[data-testid="dashboard-online-screens"]').textContent,
      String(dash.stats.online)
    );
    assert.equal(
      mounted.container.querySelector('[data-testid="dashboard-offline-screens"]').textContent,
      String(dash.stats.offline)
    );
    assert.equal(
      mounted.container.querySelector('[data-testid="dashboard-registered-screens"]').textContent,
      String(dash.stats.registered)
    );
    assert.equal(
      mounted.container.querySelector('[data-testid="dashboard-unregistered-screens"]').textContent,
      String(dash.stats.unregistered)
    );
    assert.ok(mounted.container.textContent.includes('Registered'));
    assert.ok(mounted.container.textContent.includes('Unregistered'));
    mounted.unmount();

    // Also verify AdminPage loads stats from GET /api/admin/dashboard automatically
    const adminMount = mountComponent(React.createElement(AdminMod.AdminPage, { onLogout: () => {} }));
    await waitFor(
      () =>
        adminMount.container.querySelector('[data-testid="dashboard-registered-screens"]')
          ?.textContent === String(dash.stats.registered)
    );
    adminMount.unmount();
  });

  it('F2/F3/F4: MediaTab supports 7 media types, Drive routing, Standard Drive config, Social JSON, and error surfacing', async () => {
    // Configure Standard Drive + one screen with per-screen Drive
    await ApiMod.updateStandardDriveConfig({
      enabled: true,
      mode: 'mock',
      email: 'std@adtv.local',
      folderId: 'std-folder',
    });
    await ApiMod.createDevice({
      id: 'screen-drive-tv',
      name: 'Screen With Drive',
      drive_config: {
        enabled: true,
        mode: 'mock',
        email: 'screen1@adtv.local',
        folderId: 'screen1-folder',
      },
    });

    // Upload a PDF routed to screen-drive-tv and another routed to standard Drive
    const pdfBlob = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'brochure.pdf', {
      type: 'application/pdf',
    });
    const screenUploaded = await ApiMod.uploadMediaFile({
      file: pdfBlob,
      title: 'Lobby Brochure',
      screenId: 'screen-drive-tv',
      storageMode: 'screen',
    });
    assert.equal(screenUploaded.type, 'document');
    assert.equal(screenUploaded.storage_account, 'screen');

    const stdUploaded = await ApiMod.uploadMediaFile({
      file: new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'banner.png', { type: 'image/png' }),
      title: 'Standard Banner',
      storageMode: 'standard',
    });
    assert.equal(stdUploaded.type, 'image');
    assert.equal(stdUploaded.storage_account, 'standard');

    const devices = await ApiMod.fetchDevices();
    let mediaList = await ApiMod.fetchMedia();
    const toasts = [];

    const mounted = mountComponent(
      React.createElement(MediaMod.MediaTab, {
        media: mediaList,
        devices,
        onRefresh: async () => {
          mediaList = await ApiMod.fetchMedia();
        },
        onToast: (msg) => toasts.push(msg),
      })
    );

    // Check 7 filter tabs + storage badges are rendered
    assert.ok(mounted.container.textContent.includes('PDF Docs'));
    assert.ok(mounted.container.textContent.includes('YouTube'));
    assert.ok(mounted.container.textContent.includes('TikTok'));
    assert.ok(mounted.container.textContent.includes('Instagram'));
    assert.ok(mounted.container.textContent.includes('Screen Drive (screen-drive-tv)'));
    assert.ok(mounted.container.textContent.includes('Standard Drive'));

    // Open Add Media modal -> verify PDF accept & storage controls -> switch to URL tab & add YouTube link
    clickElement(mounted.container.querySelector('[data-testid="media-add-btn"]'));
    const fileInput = mounted.container.querySelector('input[type="file"]');
    assert.ok(fileInput.getAttribute('accept').includes('application/pdf'));
    assert.ok(mounted.container.querySelector('[data-testid="media-storage-mode-select"]'));
    assert.ok(mounted.container.querySelector('[data-testid="media-screen-select"]'));

    clickElement(findButtonByText(mounted.container, 'Web Page / Social Video URL'));
    setReactInputValue(mounted.container.querySelector('[data-testid="media-url-type-select"]'), 'youtube');
    const titleInput = mounted.container.querySelector('input[placeholder*="Promo Reel"]');
    const urlInput = mounted.container.querySelector('input[placeholder*="youtube.com"]');
    setReactInputValue(titleInput, 'Brand Promo YT');
    setReactInputValue(urlInput, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    submitForm(mounted.container.querySelector('form'));

    await waitFor(() => toasts.some((t) => t.includes('YOUTUBE media added')));
    const socialData = await ApiMod.fetchSocialLinks();
    assert.ok(socialData.links.some((l) => l.type === 'youtube' && l.title === 'Brand Promo YT'));
    assert.ok(fs.existsSync(socialFile));

    // Also add TikTok & Instagram via API and verify Preview modal uses embed_url
    const tt = await ApiMod.addMediaUrl({
      title: 'TikTok Clip',
      url: 'https://www.tiktok.com/@adtv/video/7200112233',
      type: 'tiktok',
    });
    const ig = await ApiMod.addMediaUrl({
      title: 'IG Reel',
      url: 'https://www.instagram.com/reel/Cy123AbC/',
      type: 'instagram',
    });
    mediaList = await ApiMod.fetchMedia();
    mounted.rerender(
      React.createElement(MediaMod.MediaTab, {
        media: mediaList,
        devices,
        onRefresh: () => {},
        onToast: (msg) => toasts.push(msg),
      })
    );

    // Click card thumbnail to preview TikTok embed_url
    const ttCardTitle = mounted.container.querySelectorAll('div').find((d) => d.textContent === 'TikTok Clip');
    assert.ok(ttCardTitle);
    const previewImgZone = mounted.container
      .querySelectorAll('div')
      .filter((d) => d.textContent.includes('TIKTOK · https://www.tiktok.com/@adtv/video/7200112233'))
      .pop();
    clickElement(previewImgZone);
    const iframe = mounted.container.querySelector('iframe');
    assert.ok(iframe, 'Preview modal should render iframe for TikTok');
    assert.equal(iframe.getAttribute('src'), tt.embed_url);
    assert.ok(ig.embed_url.includes('/embed'));

    // Verify error handling on invalid URL submission
    clickElement(mounted.container.querySelector('[data-testid="media-add-btn"]'));
    clickElement(findButtonByText(mounted.container, 'Web Page / Social Video URL'));
    setReactInputValue(mounted.container.querySelector('[data-testid="media-url-type-select"]'), 'youtube');
    setReactInputValue(mounted.container.querySelector('input[placeholder*="Promo Reel"]'), 'Bad YT');
    setReactInputValue(mounted.container.querySelector('input[placeholder*="youtube.com"]'), 'https://example.com/not-youtube');
    submitForm(mounted.container.querySelector('form'));
    await waitFor(() => mounted.container.querySelector('[data-testid="media-modal-error"]'));
    assert.ok(
      mounted.container.querySelector('[data-testid="media-modal-error"]').textContent.length > 0
    );

    // Open Standard Drive Settings modal
    clickElement(mounted.container.querySelector('[data-testid="media-standard-drive-btn"]'));
    await waitFor(
      () =>
        mounted.container.querySelector('input[placeholder*="signage-standard"]')?.value ===
        'std@adtv.local'
    );
    assert.equal(mounted.container.querySelector('input[placeholder*="signage-standard"]').value, 'std@adtv.local');

    mounted.unmount();
  });

  it('F5/F6: PlaylistEditor protects default-playlist, renders bottom Media Library, and persists HTML5 DnD + reorder', async () => {
    const playlists = await ApiMod.fetchPlaylists();
    const defaultPl = playlists.find((p) => p.id === 'default-playlist');
    assert.ok(defaultPl, 'default-playlist must be seeded');
    assert.ok(defaultPl.items.length >= 2, 'default-playlist must have demo test images');

    // Create a second playlist so delete button logic is exercised
    const customPl = await ApiMod.createPlaylist({ name: 'Promo Loop', layout: 'lbar' });
    const allPlaylists = await ApiMod.fetchPlaylists();
    const media = await ApiMod.fetchMedia();
    const devices = await ApiMod.fetchDevices();
    const toasts = [];

    const mounted = mountComponent(
      React.createElement(PlaylistMod.PlaylistEditor, {
        playlists: allPlaylists,
        media,
        devices,
        onRefresh: () => {},
        onToast: (msg) => toasts.push(msg),
      })
    );

    // Stage 1: default-playlist shows Default badge and cannot be deleted
    assert.ok(mounted.container.querySelector('[data-testid="default-playlist-badge"]'));
    const rows = mounted.container.querySelectorAll('tbody tr');
    const defaultRow = rows.find((r) => r.textContent.includes('default-playlist') || r.textContent.includes(defaultPl.name));
    assert.ok(defaultRow);
    assert.equal(
      defaultRow.querySelector('button[title="Delete playlist"]'),
      null,
      'default-playlist must be protected from deletion'
    );

    // Open customPl for editing
    const customRow = rows.find((r) => r.textContent.includes('Promo Loop'));
    clickElement(customRow);

    // Stage 2: verify bottom Media Library exists and is below timeline in DOM order
    const timeline = mounted.container.querySelector('[data-testid="playlist-timeline"]');
    const bottomLib = mounted.container.querySelector('[data-testid="playlist-bottom-media-library"]');
    assert.ok(timeline && bottomLib);
    assert.ok(bottomLib.textContent.includes('Media Library'));

    const allDivs = mounted.container.querySelectorAll('div');
    assert.ok(
      allDivs.indexOf(timeline) < allDivs.indexOf(bottomLib),
      'Media Library must be placed at the bottom after timeline'
    );

    // Drag 2 distinct items (including duplicate drop of first item) from bottom library into timeline
    const mA = media[0];
    const mB = media[1];
    const cardA = mounted.container.querySelector(`[data-testid="library-media-${mA.id}"]`);
    const cardB = mounted.container.querySelector(`[data-testid="library-media-${mB.id}"]`);
    assert.equal(cardA.getAttribute('draggable'), 'true');

    const dt1 = new dom.FakeDataTransfer();
    ReactDOM.flushSync(() => {
      cardA.dispatchEvent(new dom.FakeEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt1 }));
      timeline.dispatchEvent(new dom.FakeEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt1 }));
      timeline.dispatchEvent(new dom.FakeEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt1 }));
    });

    const dt2 = new dom.FakeDataTransfer();
    ReactDOM.flushSync(() => {
      cardB.dispatchEvent(new dom.FakeEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      timeline.dispatchEvent(new dom.FakeEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      timeline.dispatchEvent(new dom.FakeEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
    });

    // Drop mA a second time to verify duplicate media_id doesn't collide on item.id
    const dt3 = new dom.FakeDataTransfer();
    ReactDOM.flushSync(() => {
      cardA.dispatchEvent(new dom.FakeEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt3 }));
      timeline.dispatchEvent(new dom.FakeEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt3 }));
      timeline.dispatchEvent(new dom.FakeEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt3 }));
    });

    assert.ok(mounted.container.querySelector('[data-testid="playlist-slide-2"]'));

    // Reorder slide 2 -> slide 0 via HTML5 slide drag-and-drop
    const slide2 = mounted.container.querySelector('[data-testid="playlist-slide-2"]');
    const slide0 = mounted.container.querySelector('[data-testid="playlist-slide-0"]');
    const dtReorder = new dom.FakeDataTransfer();
    ReactDOM.flushSync(() => {
      slide2.dispatchEvent(new dom.FakeEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dtReorder }));
      slide0.dispatchEvent(new dom.FakeEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dtReorder }));
      slide0.dispatchEvent(new dom.FakeEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dtReorder }));
    });

    // External arbitrary text/plain drop onto timeline or slide must be ignored (no broken draft item)
    const dtBogusTimeline = new dom.FakeDataTransfer();
    dtBogusTimeline.setData('text/plain', 'arbitrary-highlighted-text');
    const dtBogusSlide = new dom.FakeDataTransfer();
    dtBogusSlide.setData('text/plain', 'not-a-media-id');
    ReactDOM.flushSync(() => {
      timeline.dispatchEvent(new dom.FakeEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dtBogusTimeline }));
      timeline.dispatchEvent(new dom.FakeEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dtBogusTimeline }));
      slide0.dispatchEvent(new dom.FakeEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dtBogusSlide }));
      slide0.dispatchEvent(new dom.FakeEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dtBogusSlide }));
    });
    assert.equal(mounted.container.querySelector('[data-testid="playlist-slide-3"]'), null);

    // Save & Push Live -> verify persisted in SQLite
    clickElement(mounted.container.querySelector('[data-testid="playlist-save-btn"]'));
    await waitFor(() => toasts.some((t) => t.includes('saved & pushed live')));

    const persisted = await getPlaylistWithItems(customPl.id);
    assert.equal(persisted.items.length, 3);
    assert.equal(persisted.items[0].media_id, mA.id);
    assert.equal(persisted.items[1].media_id, mA.id);
    assert.equal(persisted.items[2].media_id, mB.id);
    assert.notEqual(persisted.items[0].id, persisted.items[1].id);

    mounted.unmount();
  });

  it('F7/F8/F9/F10/F11: ScreensTab pairs TV by code, displays telemetry, sends power/reload commands, saves full settings, and triggers offline alerts', async () => {
    // 1. Unpaired TV contacts /api/player/:id and sends telemetry heartbeat
    const devId = 'tv-m3-screens-01';
    const unpairedRes = await realFetch(`${baseUrl}/api/player/${devId}`);
    const unpairedData = await unpairedRes.json();
    assert.equal(unpairedData.registered, false);
    const code = unpairedData.registrationCode;

    await realFetch(`${baseUrl}/api/devices/${devId}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        versionCode: 204,
        versionName: '2.4.0',
        isDeviceOwner: true,
        resolution: '3840x2160',
        orientation: 'landscape',
        hardwareVersion: 'Amlogic-S905X4',
        softwareVersion: 'AndroidTV-14',
        ramTotalMb: 4096,
        ramFreeMb: 2150,
        storageTotalMb: 32768,
        storageFreeMb: 18400,
        uptimeSec: 7265,
        ipAddress: '10.0.0.88',
      }),
    });

    let devices = await ApiMod.fetchDevices();
    const playlists = await ApiMod.fetchPlaylists();
    const toasts = [];

    const mounted = mountComponent(
      React.createElement(ScreensMod.ScreensTab, {
        devices,
        playlists,
        onRefresh: async () => {
          devices = await ApiMod.fetchDevices();
        },
        onToast: (msg) => toasts.push(msg),
      })
    );

    // Open Add / Pair modal -> test invalid code error first -> then valid code
    clickElement(mounted.container.querySelector('[data-testid="screens-add-btn"]'));
    setReactInputValue(mounted.container.querySelector('[data-testid="pair-code-input"]'), 'BAD999');
    submitForm(mounted.container.querySelector('form'));
    await waitFor(() => mounted.container.querySelector('[data-testid="add-screen-error"]'));
    assert.ok(mounted.container.querySelector('[data-testid="add-screen-error"]').textContent.includes('Invalid'));

    setReactInputValue(mounted.container.querySelector('[data-testid="pair-code-input"]'), code);
    setReactInputValue(mounted.container.querySelector('[data-testid="add-screen-name-input"]'), 'Main Hall 4K TV');
    setReactInputValue(mounted.container.querySelector('[data-testid="add-screen-location-input"]'), 'Entrance');
    submitForm(mounted.container.querySelector('form'));
    await waitFor(() => toasts.some((t) => t.includes(`Screen paired with code ${code}`)));

    devices = await ApiMod.fetchDevices();
    mounted.rerender(
      React.createElement(ScreensMod.ScreensTab, {
        devices,
        playlists,
        onRefresh: async () => {
          devices = await ApiMod.fetchDevices();
        },
        onToast: (msg) => toasts.push(msg),
      })
    );

    // Verify telemetry appears in table and Screen is Registered
    assert.ok(mounted.container.textContent.includes('Main Hall 4K TV'));
    assert.ok(mounted.container.textContent.includes('2150 / 4096 MB'));
    assert.ok(mounted.container.textContent.includes('18400 / 32768 MB'));
    assert.ok(mounted.container.textContent.includes('Amlogic-S905X4'));

    // Toggle Power Off command
    clickElement(mounted.container.querySelector(`[data-testid="screen-power-${devId}"]`));
    await waitFor(() => toasts.some((t) => t.includes('Screen turned OFF')));
    assert.equal((await getDevice(devId)).power_on, 0);

    // Open tabbed Edit modal -> check Device Details tab -> save alerts + emergency contact + display + network
    devices = await ApiMod.fetchDevices();
    mounted.rerender(
      React.createElement(ScreensMod.ScreensTab, {
        devices,
        playlists,
        onRefresh: async () => {
          devices = await ApiMod.fetchDevices();
        },
        onToast: (msg) => toasts.push(msg),
      })
    );
    clickElement(mounted.container.querySelector(`[data-testid="screen-edit-${devId}"]`));
    clickElement(mounted.container.querySelector('[data-testid="screen-tab-details"]'));
    const detailsText = mounted.container.querySelector('[data-testid="device-details-panel"]').textContent;
    assert.ok(detailsText.includes(devId));
    assert.ok(detailsText.includes('2150 / 4096 MB'));
    assert.ok(detailsText.includes('18400 / 32768 MB'));
    assert.ok(detailsText.includes('3840x2160'));
    assert.ok(detailsText.includes('Amlogic-S905X4'));
    assert.ok(detailsText.includes('AndroidTV-14'));

    // Configure offline alert & emergency contact
    clickElement(mounted.container.querySelector('[data-testid="screen-tab-alerts"]'));
    setReactInputValue(mounted.container.querySelector('[data-testid="edit-offline-minutes-input"]'), '5');
    setReactInputValue(mounted.container.querySelector('[data-testid="edit-offline-email-input"]'), 'ops@adtv.local');
    setReactInputValue(mounted.container.querySelector('[data-testid="edit-emergency-name-input"]'), 'Facility Desk');
    setReactInputValue(mounted.container.querySelector('[data-testid="edit-emergency-phone-input"]'), '+1-555-0199');
    clickElement(mounted.container.querySelector('[data-testid="edit-screen-save-btn"]'));

    await waitFor(() => toasts.some((t) => t.includes('Screen settings saved')));
    const updatedDev = await getDevice(devId);
    assert.equal(updatedDev.offline_alert_minutes, 5);
    assert.equal(updatedDev.offline_alert_email, 'ops@adtv.local');
    assert.equal(updatedDev.emergency_contact.name, 'Facility Desk');
    assert.equal(updatedDev.emergency_contact.phone, '+1-555-0199');

    // Trigger offline alert check button -> verify button executes cleanly
    clickElement(mounted.container.querySelector('[data-testid="screens-check-alerts-btn"]'));
    await waitFor(() => toasts.some((t) => t.includes('Offline check complete')));

    mounted.unmount();
  });

  it('F2/F4/F5/F7/F8/F11/F12: PlayerPage handles unpaired graphic, paired 7-type playback, power/working-hours blackout, offline emergency cache, and AndroidKiosk bridge', async () => {
    // Pure working hours unit verification
    assert.equal(
      PlayerMod.isWithinWorkingHours(
        { enabled: true, start: '09:00', end: '17:00', days: [1], timezone: 'UTC' },
        new Date('2026-11-30T12:00:00Z') // Monday
      ),
      true
    );
    assert.equal(
      PlayerMod.isWithinWorkingHours(
        { enabled: true, start: '09:00', end: '17:00', days: [1], timezone: 'UTC' },
        new Date('2026-11-30T20:00:00Z') // Monday after hours
      ),
      false
    );

    const bridgeCalls = {
      registration: [],
      emergency: [],
      settings: [],
    };
    dom.win.AndroidKiosk = {
      getVersionCode: () => 301,
      getVersionName: () => '3.0.1',
      getDeviceId: () => 'tv-player-m3-01',
      isDeviceOwner: () => true,
      checkForUpdate: () => {},
      reloadPage: () => {},
      openSettings: () => {},
      getTelemetryJson: () =>
        JSON.stringify({
          screenId: 'tv-player-m3-01',
          ramTotalMb: 2048,
          ramFreeMb: 1024,
          storageTotalMb: 16384,
          storageFreeMb: 9000,
          uptimeSec: 420,
          softwareVersion: '3.0.1',
          resolution: '1920x1080',
          orientation: 'landscape',
          hardwareVersion: 'ATV-Stick-4K',
        }),
      saveEmergencyContact: (json) => bridgeCalls.emergency.push(JSON.parse(json)),
      applyDeviceSettings: (json) => bridgeCalls.settings.push(JSON.parse(json)),
      onRegistrationStateChanged: (reg, code) => bridgeCalls.registration.push({ reg, code }),
    };

    dom.MockEventSource.instances = [];
    const mounted = mountComponent(React.createElement(PlayerMod.PlayerPage, { deviceIdParam: 'tv-player-m3-01' }));

    // 1. Unpaired screen state: working-status SVG + registration code + bridge call
    await waitFor(() => mounted.container.querySelector('[data-testid="player-unpaired-screen"]'));
    assert.ok(mounted.container.querySelector('[data-testid="player-working-graphic"] svg'));
    const shownCode = mounted.container.querySelector('[data-testid="player-registration-code"]').textContent.trim();
    assert.match(shownCode, /^[A-Z0-9]{6,8}$/);
    assert.ok(bridgeCalls.registration.some((c) => c.reg === false && c.code === shownCode));

    // Verify telemetry from AndroidKiosk.getTelemetryJson() arrived in backend heartbeat
    await waitFor(async () => (await getDevice('tv-player-m3-01'))?.ram_total_mb === 2048);
    assert.equal((await getDevice('tv-player-m3-01')).hardware_version, 'ATV-Stick-4K');

    // 2. Admin claims code with playlist containing YouTube + PDF + Image, sets emergency contact -> SSE 'registered' flips PlayerPage
    const ytItem = await ApiMod.addMediaUrl({
      title: 'Player YT',
      url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
      type: 'youtube',
    });
    const playerPl = await ApiMod.createPlaylist({ name: 'Player 7-Type Test', layout: 'fullscreen' });
    await ApiMod.replacePlaylistItems(playerPl.id, [
      { media_id: ytItem.id, duration_sec: 15, transition: 'fade', muted: true },
    ]);
    await ApiMod.registerScreenByCode({
      registrationCode: shownCode,
      name: 'Live Kiosk Player',
      playlist_id: playerPl.id,
    });
    await ApiMod.updateDevice('tv-player-m3-01', {
      emergency_contact: {
        enabled: true,
        name: 'IT Support 24/7',
        phone: '+1-800-555-0100',
        email: 'help@adtv.local',
        message: 'Call IT Support if offline',
      },
    });

    const es = dom.MockEventSource.instances[dom.MockEventSource.instances.length - 1];
    ReactDOM.flushSync(() => {
      es.emit('registered', { deviceId: 'tv-player-m3-01' });
    });

    await waitFor(() => mounted.container.querySelector('[data-testid="player-paired-screen"]'));
    const ytIframe = await waitFor(() => mounted.container.querySelector('[data-testid="player-youtube-iframe"]'));
    assert.ok(ytIframe.getAttribute('src').includes('youtube.com/embed/aqz-KE-bpKQ'));
    assert.ok(bridgeCalls.registration.some((c) => c.reg === true));
    assert.ok(bridgeCalls.emergency.some((ec) => ec.name === 'IT Support 24/7'));
    assert.ok(dom.storage.getItem('adtv_emergency_contact_tv-player-m3-01')?.includes('IT Support 24/7'));

    // 3. SSE 'power-off' triggers blackout screen (no iframe/video playing)
    const settingsCountBeforePowerOff = bridgeCalls.settings.length;
    await ApiMod.sendDeviceCommand('tv-player-m3-01', 'power-off');
    ReactDOM.flushSync(() => {
      es.emit('power-off', { deviceId: 'tv-player-m3-01' });
    });
    await waitFor(
      () =>
        mounted.container.querySelector('[data-testid="player-power-blackout"]') &&
        bridgeCalls.settings.length > settingsCountBeforePowerOff
    );
    assert.equal(mounted.container.querySelector('iframe'), null);

    // Restore power-on and wait for its fetchConfig() + applyDeviceSettings() to complete
    const settingsCountBeforePowerOn = bridgeCalls.settings.length;
    await ApiMod.sendDeviceCommand('tv-player-m3-01', 'power-on');
    ReactDOM.flushSync(() => {
      es.emit('power-on', { deviceId: 'tv-player-m3-01' });
    });
    await waitFor(
      () =>
        mounted.container.querySelector('[data-testid="player-paired-screen"]') &&
        bridgeCalls.settings.length > settingsCountBeforePowerOn
    );

    // 4. Simulate admin panel unreachable (>=2 fetch failures) -> renders cached emergency contact from localStorage
    let overrideHits = 0;
    fetchOverride = async () => {
      overrideHits += 1;
      throw new Error('ECONNREFUSED');
    };
    ReactDOM.flushSync(() => {
      es.emit('config-updated', {});
      es.emit('config-updated', {});
    });
    await waitFor(() => mounted.container.querySelector('[data-testid="player-offline-emergency"]'));
    const offlineText = mounted.container.querySelector('[data-testid="player-offline-emergency"]').textContent;
    assert.ok(offlineText.includes('IT Support 24/7'));
    assert.ok(offlineText.includes('+1-800-555-0100'));

    fetchOverride = null;
    mounted.unmount();
    dom.win.AndroidKiosk = undefined;
  });

  it('PlayerPage renders image, video, PDF document, web, TikTok, Instagram, and working-hours standby', async () => {
    const devId = 'tv-player-7types';
    const session = await realFetch(`${baseUrl}/api/player/${devId}`);
    const { registrationCode } = await session.json();
    const pl = await ApiMod.createPlaylist({ name: '7-Type Verification', layout: 'lbar' });
    await ApiMod.registerScreenByCode({
      registrationCode,
      name: '7-Type Screen',
      playlist_id: pl.id,
    });

    const mediaDocs = [
      await ApiMod.addMediaUrl({ title: 'PDF Menu', url: 'https://example.com/menu.pdf', type: 'document' }),
      await ApiMod.addMediaUrl({ title: 'Web Portal', url: 'https://example.com/status', type: 'web' }),
      await ApiMod.addMediaUrl({ title: 'TikTok Embed', url: 'https://www.tiktok.com/@adtv/video/7200999888', type: 'tiktok' }),
      await ApiMod.addMediaUrl({ title: 'Instagram Embed', url: 'https://www.instagram.com/reel/AbCd1234/', type: 'instagram' }),
      await ApiMod.addMediaUrl({ title: 'Video Clip', url: 'https://example.com/clip.mp4', type: 'video' }),
      await ApiMod.addMediaUrl({ title: 'Image Slide', url: 'https://example.com/slide.png', type: 'image' }),
    ];

    dom.MockEventSource.instances = [];
    const mounted = mountComponent(React.createElement(PlayerMod.PlayerPage, { deviceIdParam: devId }));
    try {
      await waitFor(() => mounted.container.querySelector('[data-testid="player-paired-screen"]'));
      const es = dom.MockEventSource.instances[dom.MockEventSource.instances.length - 1];

      for (const [m, expectedSelector, expectedSub] of [
        [mediaDocs[0], '[data-testid="player-document-iframe"]', 'menu.pdf'],
        [mediaDocs[1], '[data-testid="player-web-iframe"]', 'example.com/status'],
        [mediaDocs[2], '[data-testid="player-tiktok-iframe"]', 'tiktok.com/embed/v2/7200999888'],
        [mediaDocs[3], '[data-testid="player-instagram-iframe"]', 'instagram.com/reel/AbCd1234/embed'],
        [mediaDocs[4], 'video', 'clip.mp4'],
        [mediaDocs[5], 'img', 'slide.png'],
      ]) {
        await ApiMod.replacePlaylistItems(pl.id, [
          { media_id: m.id, duration_sec: 10, transition: 'fade', muted: true },
        ]);
        ReactDOM.flushSync(() => es.emit('playlist-updated', { playlistId: pl.id }));
        const el = await waitFor(() => {
          const found = mounted.container.querySelector(expectedSelector);
          return found && (found.getAttribute('src') || '').includes(expectedSub) ? found : null;
        });
        assert.ok(el);
      }

      // Configure working_hours excluding today's ISO weekday -> triggers standby blackout
      const now = new Date();
      const todayIso = now.getUTCDay() === 0 ? 7 : now.getUTCDay();
      const otherDays = [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== todayIso);
      await ApiMod.updateDevice(devId, {
        working_hours: {
          enabled: true,
          start: '08:00',
          end: '20:00',
          days: otherDays,
          timezone: 'UTC',
        },
      });
      ReactDOM.flushSync(() => es.emit('config-updated', { deviceId: devId }));
      const blackout = await waitFor(() => mounted.container.querySelector('[data-testid="player-power-blackout"]'));
      assert.ok(blackout.textContent.includes('Outside Working Hours'));
    } finally {
      mounted.unmount();
    }
  });

  it('PlayerPage Probe 5 regression: fresh unpaired device booting during outage recovers via /revision without showing No Active Media', async () => {
    const devId = 'tv-fresh-outage';
    dom.storage.removeItem(`adtv_cached_config_${devId}`);
    dom.storage.removeItem(`adtv_emergency_contact_${devId}`);

    let serverDown = true;
    let recoveredConfigFetches = 0;
    let recoveredRevisionPolls = 0;
    fetchOverride = async (input, init, passthrough) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (serverDown) {
        throw new Error('ECONNREFUSED');
      }
      if (url === `/api/player/${devId}`) recoveredConfigFetches += 1;
      if (url === `/api/player/${devId}/revision`) recoveredRevisionPolls += 1;
      if (typeof input === 'string' && input.startsWith('/')) {
        return passthrough(`${baseUrl}${input}`, init);
      }
      return passthrough(input, init);
    };

    dom.MockEventSource.instances = [];
    const mounted = mountComponent(React.createElement(PlayerMod.PlayerPage, { deviceIdParam: devId }));
    try {
      // Initial connecting state must NOT display "No Active Media"
      assert.ok(mounted.container.querySelector('[data-testid="player-connecting"]'));
      assert.equal(mounted.container.textContent.includes('No Active Media'), false);

      // Wait for >= 2 consecutive fetch failures (initial fetchConfig + first 4s /revision poll)
      await waitFor(() => mounted.container.querySelector('[data-testid="player-offline-emergency"]'), 6500);
      assert.equal(mounted.container.textContent.includes('No Active Media'), false);

      // Restore server -> next /revision poll must trigger fetchConfig() and render unpaired screen
      serverDown = false;
      await waitFor(() => mounted.container.querySelector('[data-testid="player-unpaired-screen"]'), 6500);
      assert.equal(mounted.container.textContent.includes('No Active Media'), false);
      const code = mounted.container.querySelector('[data-testid="player-registration-code"]')?.textContent?.trim() || '';
      assert.match(code, /^[A-Z0-9]{6,8}$/);
      assert.equal(recoveredConfigFetches, 1, 'Recovery should fetch config once');

      // Wait one more steady-state /revision poll cycle and confirm fetchConfig() does not loop
      const pollsAtRecovery = recoveredRevisionPolls;
      await waitFor(() => recoveredRevisionPolls > pollsAtRecovery, 6500);
      assert.equal(recoveredConfigFetches, 1, 'Steady-state /revision poll must not re-fetch config');
    } finally {
      fetchOverride = null;
      mounted.unmount();
    }
  });

  it('Tier 5: workingHours overnight & empty days, ScreensTab empty days preservation, LoginPage, ApkReleasesTab XSS/validation, and PlaylistEditor duration/partial save', async () => {
    // 1) PlayerPage.isWithinWorkingHours overnight (22:00-06:00, days: [1]) & days: []
    const overnightCfg = { enabled: true, start: '22:00', end: '06:00', days: [1], timezone: 'UTC' };
    assert.equal(
      PlayerMod.isWithinWorkingHours(overnightCfg, new Date('2026-11-30T02:00:00Z')),
      false,
      'Monday 02:00 UTC must be false when only Monday (1) starts at 22:00'
    );
    assert.equal(
      PlayerMod.isWithinWorkingHours(overnightCfg, new Date('2026-11-30T23:00:00Z')),
      true,
      'Monday 23:00 UTC must be true'
    );
    assert.equal(
      PlayerMod.isWithinWorkingHours(overnightCfg, new Date('2026-12-01T02:00:00Z')),
      true,
      'Tuesday 02:00 UTC must be true (overnight carryover from Monday 22:00)'
    );
    assert.equal(
      PlayerMod.isWithinWorkingHours(overnightCfg, new Date('2026-12-01T06:00:00Z')),
      false,
      'Tuesday 06:00 UTC must be false (end exclusive)'
    );
    assert.equal(
      PlayerMod.isWithinWorkingHours(
        { enabled: true, start: '00:00', end: '23:59', days: [], timezone: 'UTC' },
        new Date('2026-11-30T12:00:00Z')
      ),
      false,
      'Empty days[] must return false'
    );

    // 2) ScreensTab preserves empty working_hours.days = [] on edit/save
    const emptyDaysDev = await ApiMod.createDevice({
      id: 'tv-empty-days-ui',
      name: 'Empty Days UI',
      working_hours: { enabled: true, start: '08:00', end: '20:00', days: [], timezone: 'UTC' },
    });
    const playlists = await ApiMod.fetchPlaylists();
    const screenToasts = [];
    const screensMount = mountComponent(
      React.createElement(ScreensMod.ScreensTab, {
        devices: [emptyDaysDev],
        playlists,
        onRefresh: () => {},
        onToast: (m) => screenToasts.push(m),
      })
    );
    try {
      clickElement(screensMount.container.querySelector('[data-testid="screen-edit-tv-empty-days-ui"]'));
      clickElement(screensMount.container.querySelector('[data-testid="edit-screen-save-btn"]'));
      await waitFor(() => screenToasts.some((t) => t.includes('Screen settings saved')));
      const savedDev = await getDevice('tv-empty-days-ui');
      assert.deepEqual(savedDev.working_hours.days, []);
    } finally {
      screensMount.unmount();
    }

    // 3) LoginPage auth error & success flow
    const savedToken = dom.storage.getItem('adtv_admin_token');
    dom.storage.removeItem('adtv_admin_token');
    let loginSuccessCount = 0;
    const loginMount = mountComponent(
      React.createElement(LoginMod.LoginPage, {
        onSuccess: () => {
          loginSuccessCount += 1;
        },
      })
    );
    try {
      const pwInput = loginMount.container.querySelector('input[type="password"]');
      setReactInputValue(pwInput, 'wrong-password');
      submitForm(loginMount.container.querySelector('form'));
      await waitFor(() => loginMount.container.textContent.includes('Invalid credentials'));
      assert.equal(loginSuccessCount, 0);

      setReactInputValue(pwInput, process.env.ADMIN_PASSWORD || 'admin123');
      submitForm(loginMount.container.querySelector('form'));
      await waitFor(() => loginSuccessCount === 1);
      assert.ok(dom.storage.getItem('adtv_admin_token'));
    } finally {
      loginMount.unmount();
      if (savedToken) dom.storage.setItem('adtv_admin_token', savedToken);
    }

    // 4) ApkReleasesTab form validation, valid URL submission, and unsafe download_url guard
    const apkToasts = [];
    const apkReleases = [
      {
        id: 'apk-xss-1',
        version_code: 9,
        version_name: '9.0.0',
        filename: 'xss.apk',
        download_url: 'javascript:alert(document.domain)',
        size_bytes: 0,
        sha256: 'abc',
        changelog: 'xss',
        mandatory: 0,
        created_at: Date.now(),
      },
      {
        id: 'apk-ok-1',
        version_code: 8,
        version_name: '8.0.0',
        filename: 'ok.apk',
        download_url: 'https://cdn.example.com/ok.apk',
        size_bytes: 1024,
        sha256: 'def',
        changelog: 'ok',
        mandatory: 0,
        created_at: Date.now() - 1000,
      },
    ];
    const apkMount = mountComponent(
      React.createElement(ApkMod.ApkReleasesTab, {
        releases: apkReleases,
        onRefresh: () => {},
        onToast: (m) => apkToasts.push(m),
      })
    );
    try {
      // Unsafe javascript: release must NOT render as <a href="javascript:...">
      assert.ok(apkMount.container.querySelector('[data-testid="apk-unsafe-url-apk-xss-1"]'));
      const badAnchor = apkMount.container
        .querySelectorAll('a')
        .find((a) => (a.getAttribute('href') || '').startsWith('javascript:'));
      assert.equal(badAnchor, undefined);
      const okAnchor = apkMount.container
        .querySelectorAll('a')
        .find((a) => a.getAttribute('href') === 'https://cdn.example.com/ok.apk');
      assert.ok(okAnchor);

      // Switch to External APK URL mode, test invalid versionCode=0 and javascript: URL validation
      clickElement(findButtonByText(apkMount.container, 'External APK URL'));
      const verInput = apkMount.container.querySelector('input[type="number"]');
      const urlInput = apkMount.container.querySelector('input[type="url"]');
      setReactInputValue(verInput, '0');
      setReactInputValue(urlInput, 'https://cdn.example.com/v0.apk');
      submitForm(apkMount.container.querySelector('form'));
      assert.ok(apkMount.container.textContent.includes('Version code must be an integer >= 1'));

      setReactInputValue(verInput, '10');
      setReactInputValue(urlInput, 'javascript:alert(1)');
      submitForm(apkMount.container.querySelector('form'));
      assert.ok(apkMount.container.textContent.includes('Download URL must be a valid http:// or https:// URL'));

      // Valid submission succeeds against real backend
      setReactInputValue(urlInput, 'https://cdn.example.com/v10.apk');
      submitForm(apkMount.container.querySelector('form'));
      await waitFor(() => apkToasts.some((t) => t.includes('Published APK')));
    } finally {
      apkMount.unmount();
    }

    // 5) PlaylistEditor duration 0 clamping + partial saveAll failure handling
    const durPl = await ApiMod.createPlaylist({ name: 'Dur Clamp & Partial Fail', layout: 'fullscreen' });
    const mediaList = await ApiMod.fetchMedia();
    const plMount = mountComponent(
      React.createElement(PlaylistMod.PlaylistEditor, {
        playlists: [durPl],
        media: mediaList,
        devices: [],
        initialPlaylistId: durPl.id,
        onRefresh: () => {},
        onToast: () => {},
      })
    );
    try {
      const addBtn = plMount.container.querySelector(`[data-testid="library-add-${mediaList[0].id}"]`);
      assert.ok(addBtn);
      clickElement(addBtn);
      const durInput = plMount.container.querySelector('[data-testid="playlist-slide-0"] input[type="number"]');
      setReactInputValue(durInput, '0');

      clickElement(plMount.container.querySelector('[data-testid="playlist-save-btn"]'));
      await waitFor(async () => (await getPlaylistWithItems(durPl.id))?.items?.length === 1);
      const clampedPl = await getPlaylistWithItems(durPl.id);
      assert.equal(clampedPl.items[0].duration_sec, 2, 'Duration 0 must clamp to >= 2');

      // Simulate partial saveAll failure where PUT /playlists/:id succeeds but PUT /items fails
      fetchOverride = async (input, init, passthrough) => {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.endsWith(`/api/admin/playlists/${durPl.id}/items`) && init?.method === 'PUT') {
          return new Response(JSON.stringify({ error: 'Simulated items failure' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return passthrough(typeof input === 'string' && input.startsWith('/') ? `${baseUrl}${input}` : input, init);
      };
      clickElement(plMount.container.querySelector('[data-testid="playlist-save-btn"]'));
      await waitFor(() => plMount.container.textContent.includes('Simulated items failure'));
      assert.equal(plMount.container.querySelector('[data-testid="playlist-save-btn"]').disabled, false);
    } finally {
      fetchOverride = null;
      plMount.unmount();
    }
  });
});
