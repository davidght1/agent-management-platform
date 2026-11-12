export interface PreviewBootstrapState {
  resultId: string;
  revision: number;
  sourceHash: string;
  data: Record<string, string>;
}
export interface PreviewBootstrapConfiguration extends PreviewBootstrapState {
  nonce: string;
  parentOrigin: string;
}

const safeJson = (value: unknown) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** Trusted code is inserted before artifact scripts; the stored artifact is unchanged. */
export function buildPreviewDocument(html: string, configuration: PreviewBootstrapConfiguration): string {
  // A literal script avoids relying on a bundler's Function#toString output.
  const runtime = String.raw`(() => {
    'use strict';
    const seed = JSON.parse(__OFFICE_PREVIEW_SEED__);
    const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
    const clone = value => { const copy = Object.create(null); for (const key of Object.keys(value)) copy[key] = value[key]; return copy; };
    const bytes = value => new TextEncoder().encode(value).length;
    let revision = seed.revision;
    let sequence = 0;
    let acknowledged = 0;
    let pending = false;
    let persistent = clone(seed.data);
    function post(type, detail = {}) {
      if (window.parent === window) return;
      window.parent.postMessage({ channel: 'office-result-preview-v1', type, nonce: seed.nonce, documentId: seed.documentId, sourceHash: seed.sourceHash, resultId: seed.resultId, ...detail }, seed.parentOrigin);
    }
    function notify() {
      window.dispatchEvent(new CustomEvent('office-preview-save-status', { detail: { pending: sequence > acknowledged, revision } }));
    }
    function changed() {
      sequence += 1;
      notify();
      if (pending) return;
      pending = true;
      queueMicrotask(() => { pending = false; post('state', { sequence, data: clone(persistent) }); });
    }
    function checked(value) {
      const keys = Object.keys(value);
      if (keys.length > 256 || bytes(JSON.stringify(value)) > 262144 || keys.some(key => bytes(key) > 512 || bytes(value[key]) > 131072)) {
        throw new DOMException('This preview has reached its local data limit. Export or remove data before saving more.', 'QuotaExceededError');
      }
      return value;
    }
    function storage(initial, durable) {
      let data = clone(initial);
      const target = Object.create(null);
      const replace = next => { checked(next); data = next; if (durable) { persistent = clone(next); changed(); } };
      const methods = {
        getItem: key => { key = String(key); return own(data, key) ? data[key] : null; },
        setItem: (key, value) => { key = String(key); value = String(value); if (own(data, key) && data[key] === value) return; const next = clone(data); next[key] = value; replace(next); },
        removeItem: key => { key = String(key); if (!own(data, key)) return; const next = clone(data); delete next[key]; replace(next); },
        clear: () => { if (Object.keys(data).length) replace(Object.create(null)); },
        key: index => Object.keys(data)[Number(index) >>> 0] ?? null,
      };
      for (const [key, value] of Object.entries(methods)) Object.defineProperty(target, key, { value, configurable: true });
      Object.defineProperty(target, 'length', { get: () => Object.keys(data).length, configurable: true });
      return new Proxy(target, {
        get: (object, key, receiver) => key === Symbol.toStringTag ? 'Storage' : Reflect.has(object, key) ? Reflect.get(object, key, receiver) : typeof key === 'string' && own(data, key) ? data[key] : undefined,
        has: (object, key) => Reflect.has(object, key) || typeof key === 'string' && own(data, key),
        set: (_object, key, value) => { if (typeof key !== 'string') return false; methods.setItem(key, value); return true; },
        deleteProperty: (_object, key) => { if (typeof key !== 'string') return false; methods.removeItem(key); return true; },
        defineProperty: (_object, key, descriptor) => { if (typeof key !== 'string' || !own(descriptor, 'value')) return false; methods.setItem(key, descriptor.value); return true; },
        ownKeys: () => Object.keys(data),
        getOwnPropertyDescriptor: (object, key) => own(object, key) ? Reflect.getOwnPropertyDescriptor(object, key) : typeof key === 'string' && own(data, key) ? { value: data[key], writable: true, enumerable: true, configurable: true } : undefined,
      });
    }
    let storageProblem = false;
    try {
      Object.defineProperty(window, 'localStorage', { value: storage(seed.data, true), configurable: true });
      // Session data deliberately remains ephemeral to this preview document.
      Object.defineProperty(window, 'sessionStorage', { value: storage(Object.create(null), false), configurable: true });
    } catch { storageProblem = true; }
    Object.defineProperty(window, 'OfficePreviewCapabilities', { value: Object.freeze({ persistentLocalStorage: !storageProblem, ephemeralSessionStorage: !storageProblem, fetchNetwork: false, nativeTools: false, downloads: false }), configurable: false });
    window.addEventListener('message', event => {
      const value = event.data;
      if (event.source !== window.parent || !value || value.channel !== 'office-result-preview-v1' || value.nonce !== seed.nonce || value.documentId !== seed.documentId || value.sourceHash !== seed.sourceHash) return;
      if (value.type === 'state-ack' && Number.isSafeInteger(value.sequence) && value.sequence <= sequence && Number.isSafeInteger(value.revision) && value.revision >= revision) {
        acknowledged = Math.max(acknowledged, value.sequence); revision = value.revision; notify();
      } else if (value.type === 'state-error') {
        window.dispatchEvent(new CustomEvent('office-preview-save-error', { detail: { message: String(value.message || 'Preview changes have not been saved.') } }));
      }
    });
    window.addEventListener('error', event => {
      const resource = event.target && event.target !== window;
      post('diagnostic', { kind: resource ? 'resource' : 'runtime', message: resource ? 'A generated preview resource was blocked or failed to load.' : String(event.message || 'Generated preview JavaScript failed.').slice(0, 1000) });
    }, true);
    window.addEventListener('unhandledrejection', event => {
      const reason = event.reason;
      post('diagnostic', { kind: 'promise', message: String(reason && reason.message || reason || 'Generated preview promise failed.').slice(0, 1000) });
    });
    window.addEventListener('securitypolicyviolation', event => post('diagnostic', { kind: 'blocked', message: 'The generated preview attempted an unavailable capability: ' + String(event.violatedDirective || 'content policy').slice(0, 80) }));
    window.addEventListener('input', () => post('interaction'), true);
    window.addEventListener('change', () => post('interaction'), true);
    post('ready', { revision, data: clone(persistent) });
    if (storageProblem) post('diagnostic', { message: 'The isolated preview could not prepare its local data storage.', kind: 'storage' });
  })();`;
  const script = `<script data-office-preview-runtime>${runtime.replace('__OFFICE_PREVIEW_SEED__', safeJson(JSON.stringify({ ...configuration, documentId: crypto.randomUUID() })))}</script>`;
  // Retain standards mode, including quoted public/system identifiers containing >.
  if (/^<!doctype\s+html\b/i.test(html)) {
    let quote = '';
    for (let index = 2; index < html.length; index++) {
      const character = html[index]!;
      if (quote) { if (character === quote) quote = ''; }
      else if (character === '"' || character === "'") quote = character;
      else if (character === '>') return `${html.slice(0, index + 1)}${script}${html.slice(index + 1)}`;
    }
  }
  return script + html;
}
