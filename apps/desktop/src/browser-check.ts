import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import type { BrowserWindow as ElectronBrowserWindow } from 'electron';
import type { BrowserCheckInput, BrowserCheckResult, BrowserCheckStep } from './workspace-tools.js';

const maximumHtmlBytes = 250 * 1024;
const timeoutMs = 10_000;
const checkWorld = 1017;
const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; font-src 'none'; media-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const allowedActions = new Set(['assert_text', 'assert_value', 'click', 'fill', 'assert_visible']);
const memoryStorage = `<script>(() => {
  const storage = () => {
    const values = new Map();
    return Object.freeze({
      get length() { return values.size; },
      key(index) { return [...values.keys()][Number(index)] ?? null; },
      getItem(key) { return values.get(String(key)) ?? null; },
      setItem(key, value) {
        key = String(key); value = String(value);
        const next = new Map(values); next.set(key, value);
        if (next.size > 100 || [...next].reduce((bytes, pair) => bytes + new TextEncoder().encode(pair.join('')).length, 0) > 100000) throw new DOMException('The check-only storage limit was reached.', 'QuotaExceededError');
        values.set(key, value);
      },
      removeItem(key) { values.delete(String(key)); },
      clear() { values.clear(); }
    });
  };
  Object.defineProperty(window, 'localStorage', { value: storage(), configurable: false });
  Object.defineProperty(window, 'sessionStorage', { value: storage(), configurable: false });
})();</script>`;

/** All model-supplied selectors and values remain data, never JavaScript source. */
export function validateBrowserCheck(input: BrowserCheckInput): void {
  if (!input || typeof input.html !== 'string' || Buffer.byteLength(input.html) === 0 || Buffer.byteLength(input.html) > maximumHtmlBytes || !input.signal || typeof input.signal.addEventListener !== 'function') throw new Error('The HTML browser-check input is invalid.');
  if (!Array.isArray(input.checks) || input.checks.length > 20) throw new Error('A browser check accepts at most 20 declarative steps.');
  for (const step of input.checks) {
    if (!step || typeof step !== 'object' || !allowedActions.has(step.action) || typeof step.selector !== 'string' || !step.selector.trim() || step.selector.length > 500) throw new Error('Use a supported browser-check action and a bounded CSS selector.');
    if (Object.keys(step).some(key => !['action', 'selector', 'text', 'value'].includes(key))) throw new Error('Browser checks accept declarative actions only.');
    if (step.action === 'assert_text' && (typeof step.text !== 'string' || !step.text.trim() || step.text.length > 4_000)) throw new Error('A text assertion needs nonempty bounded expected text.');
    if ((step.action === 'fill' || step.action === 'assert_value') && (typeof step.value !== 'string' || step.value.length > 4_000)) throw new Error('A value action needs a bounded value.');
  }
}

/** The security policy precedes every byte of untrusted markup. */
export function browserCheckDocument(html: string): string {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${memoryStorage}${html.replace(/^\s*<!doctype\s+html\s*>/i, '')}`;
}

export function browserCheckStepScript(step: BrowserCheckStep): string {
  return `(() => {
    const step = ${JSON.stringify(step)};
    let element;
    try { element = document.querySelector(step.selector); }
    catch { return { passed: false, message: 'The CSS selector is invalid.' }; }
    if (!element) return { passed: false, message: 'The selected element was not found.' };
    const visible = () => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
    };
    if (step.action === 'assert_visible') return { passed: visible(), message: visible() ? 'The element is rendered and visible.' : 'The element is not visible.' };
    if (step.action === 'assert_text') {
      const actual = element.textContent || '';
      return { passed: actual.includes(step.text), message: actual.includes(step.text) ? 'Expected text is present.' : 'Expected text is missing.' };
    }
    if (step.action === 'assert_value') {
      const actual = 'value' in element ? element.value : undefined;
      return { passed: actual === step.value, message: actual === step.value ? 'The field has the expected value.' : 'The field value differs.' };
    }
    if (step.action === 'click') {
      if (!(element instanceof HTMLElement) || !visible() || ('disabled' in element && element.disabled)) return { passed: false, message: 'The selected element cannot be clicked.' };
      element.click();
      return { passed: true, message: 'A DOM click was dispatched; this is not a trusted physical pointer event.' };
    }
    if (step.action === 'fill') {
      if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) || !visible() || element.disabled || ('readOnly' in element && element.readOnly)) return { passed: false, message: 'The selected element is not an editable visible field.' };
      if (element instanceof HTMLInputElement && ['file','password','hidden'].includes(element.type)) return { passed: false, message: 'This field type cannot be filled by a browser check.' };
      const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set;
      setter.call(element, step.value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return { passed: true, message: 'The field was filled and input/change events were dispatched.' };
    }
    return { passed: false, message: 'Unsupported browser-check action.' };
  })()`;
}

const baselineScript = `(() => {
  const body = document.body;
  if (!body) return { passed: false, message: 'No document body was rendered.' };
  const visibleContent = body.innerText.trim().length > 0 || !!body.querySelector('input,button,select,textarea,canvas,svg,img');
  return { passed: visibleContent, message: visibleContent ? 'The isolated document rendered content at a 1200 by 800 viewport.' : 'The document rendered no visible text or controls.' };
})()`;

interface StepOutcome { passed: boolean; message: string; }
function outcome(value: unknown): StepOutcome {
  if (value && typeof value === 'object' && 'passed' in value && typeof value.passed === 'boolean' && 'message' in value && typeof value.message === 'string') return { passed: value.passed, message: value.message.slice(0, 500) };
  return { passed: false, message: 'The renderer did not return a valid check result.' };
}

/**
 * Executes generated HTML only in a disposable Chromium renderer. No Office
 * cookies, preload, Node APIs, network, native tool or external navigation exists.
 * These are named DOM checks, never blanket proof of product correctness.
 */
export async function runBrowserCheck(input: BrowserCheckInput): Promise<BrowserCheckResult> {
  validateBrowserCheck(input);
  if (input.signal.aborted) return { passed: false, checks: [{ name: 'Browser check', passed: false, message: 'The check was cancelled before rendering.' }] };
  const { BrowserWindow, session } = await import('electron');
  const isolatedSession = session.fromPartition(`office-check-${randomUUID()}`, { cache: false });
  let checker: ElectronBrowserWindow | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectStopped: (error: Error) => void = () => {};
  let scriptErrors = 0;
  const proxySockets = new Set<Socket>();
  const denyProxy = createServer(socket => { proxySockets.add(socket); socket.once('close', () => proxySockets.delete(socket)); socket.destroy(); });
  const destroy = () => { if (checker && !checker.isDestroyed()) checker.destroy(); };
  const stop = () => { destroy(); rejectStopped(new Error('The browser check was cancelled.')); };
  const stopped = new Promise<never>((_resolve, reject) => { rejectStopped = reject; });
  // Abort can arrive before loadURL attaches the race handlers.
  void stopped.catch(() => {});
  input.signal.addEventListener('abort', stop, { once: true });
  isolatedSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolatedSession.setPermissionCheckHandler(() => false);
  isolatedSession.setDevicePermissionHandler(() => false);
  isolatedSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => callback({ cancel: !details.url.startsWith('data:') }));
  isolatedSession.on('will-download', (event, item) => { event.preventDefault(); item.cancel(); });
  try {
    if (input.signal.aborted) throw new Error('The browser check was cancelled.');
    timer = setTimeout(() => { destroy(); rejectStopped(new Error('The isolated browser check reached its 10-second time limit.')); }, timeoutMs);
    await Promise.race([new Promise<void>((ready, reject) => { denyProxy.once('error', reject); denyProxy.listen(0, '127.0.0.1', ready); }), stopped]);
    const address = denyProxy.address();
    if (!address || typeof address === 'string') throw new Error('The checker deny proxy is unavailable.');
    // CSP/webRequest do not cover every WebRTC transport. All session proxy-aware
    // traffic reaches our owned rejecting endpoint, including loopback targets;
    // WebRTC is separately forbidden from using direct/non-proxied UDP.
    await Promise.race([isolatedSession.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${address.port}`, proxyBypassRules: '<-loopback>' }), stopped]);
    if (input.signal.aborted) throw new Error('The browser check was cancelled.');
    checker = new BrowserWindow({ show: false, width: 1200, height: 800, useContentSize: true, webPreferences: { session: isolatedSession, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, backgroundThrottling: false, spellcheck: false, safeDialogs: true, disableDialogs: true } });
    const contents = checker.webContents;
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    if (contents.getWebRTCIPHandlingPolicy() !== 'disable_non_proxied_udp') throw new Error('The checker could not enforce its WebRTC transport policy.');
    contents.setAudioMuted(true);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-frame-navigate', event => event.preventDefault());
    contents.on('will-redirect', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('console-message', details => { if (details.level === 'error') scriptErrors++; });
    contents.on('render-process-gone', () => rejectStopped(new Error('The isolated browser renderer stopped before its checks finished.')));
    const execute = async (): Promise<BrowserCheckResult> => {
      await checker!.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(browserCheckDocument(input.html))}`);
      const checks: BrowserCheckResult['checks'] = [];
      const evaluate = async (code: string) => outcome(await contents.executeJavaScriptInIsolatedWorld(checkWorld, [{ code }]));
      // Observe initial async bootstrap/errors before checking the document. This
      // bounded interval is part of the same native deadline, not an idle runner.
      await contents.executeJavaScriptInIsolatedWorld(checkWorld, [{ code: 'new Promise(resolve => setTimeout(resolve, 1000))' }]);
      checks.push({ name: 'Rendered document', ...await evaluate(baselineScript) });
      checks.push({ name: 'Check-only storage', passed: true, message: 'localStorage and sessionStorage use separate bounded in-memory stores. No persistence or Office data was read or tested.' });
      for (const [index, step] of input.checks.entries()) {
        if (input.signal.aborted) throw new Error('The browser check was cancelled.');
        const result = await evaluate(browserCheckStepScript(step));
        checks.push({ name: `${index + 1}. ${step.action} ${step.selector}`.slice(0, 500), ...result });
        if (!result.passed) break;
        // Allow ordinary event handlers/microtasks and one rendering turn between
        // declarative actions; all work remains covered by the native deadline.
        await contents.executeJavaScriptInIsolatedWorld(checkWorld, [{ code: 'new Promise(resolve => setTimeout(resolve, 30))' }]);
      }
      checks.push({ name: 'Renderer errors', passed: scriptErrors === 0, message: scriptErrors ? `The renderer recorded ${scriptErrors} error messages. Review the generated document.` : 'No renderer error messages were observed during these checks.' });
      return { passed: checks.every(check => check.passed), checks };
    };
    return await Promise.race([execute(), stopped]);
  } catch (error) {
    const known = error instanceof Error && ['The browser check was cancelled.', 'The isolated browser check reached its 10-second time limit.', 'The isolated browser renderer stopped before its checks finished.'].includes(error.message);
    return { passed: false, checks: [{ name: 'Browser check', passed: false, message: known ? error.message : 'The isolated document could not complete its browser checks.' }] };
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener('abort', stop);
    destroy();
    for (const socket of proxySockets) socket.destroy();
    if (denyProxy.listening) await new Promise<void>(done => denyProxy.close(() => done()));
    isolatedSession.webRequest.onBeforeRequest(null);
    await isolatedSession.clearStorageData().catch(() => {});
    await isolatedSession.clearCache().catch(() => {});
  }
}
