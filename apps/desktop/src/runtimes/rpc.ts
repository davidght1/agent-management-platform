import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { startProcess, type DesktopCommand } from './process.js';
import { codexProcessArguments } from './codex-policy.js';

export type RpcRecord = Record<string, unknown>;
export const record = (value: unknown): RpcRecord => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RpcRecord : {};
export interface RpcRequest { id: string | number; method: string; params: RpcRecord; }

/** Codex's official stdio transport is one JSON object per line, without jsonrpc. */
export class CodexRpc {
  readonly child: ChildProcessWithoutNullStreams;
  readonly stopped: Promise<void>;
  private counter = 0;
  private buffer = '';
  private closed = false;
  private readonly pending = new Map<number, { resolve: (value: RpcRecord) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  readonly notifications = new Set<(method: string, params: RpcRecord) => void>();
  readonly requests = new Set<(request: RpcRequest) => void>();
  readonly exits = new Set<(code: number | null) => void>();
  constructor(command: DesktopCommand, env?: NodeJS.ProcessEnv) {
    this.child = startProcess(command, codexProcessArguments, env ? { env } : {});
    this.stopped = new Promise(done => this.child.once('close', () => done()));
    // Node's stream decoder retains incomplete UTF-8 code points across chunks.
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      if (this.closed) return;
      this.buffer += chunk;
      if (this.buffer.length > 4_000_000) { this.close(); return; }
      let end: number;
      while (!this.closed && (end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
        if (!line.trim()) continue;
        try { this.message(record(JSON.parse(line))); } catch { /* Never execute non-protocol stdout. */ }
      }
    });
    this.child.stderr.resume();
    // A native process can close its input before its process-close event. Keep
    // this listener after shutdown too: an already queued write can report a
    // delayed EPIPE after our owned child has been stopped.
    this.child.stdin.on('error', () => this.close());
    this.child.on('error', () => this.onExit(null));
    this.child.on('close', code => this.onExit(code));
  }
  private onExit(code: number | null) {
    if (this.closed) return; this.closed = true;
    for (const wait of this.pending.values()) { clearTimeout(wait.timer); wait.reject(new Error('The native Codex process stopped.')); }
    this.pending.clear(); for (const listener of this.exits) listener(code);
  }
  private message(value: RpcRecord) {
    if (this.closed) return;
    if (typeof value.method === 'string') {
      const params = record(value.params);
      if (typeof value.id === 'string' || typeof value.id === 'number') {
        if (this.requests.size) for (const listener of this.requests) listener({ id: value.id, method: value.method, params });
        else this.reject(value.id);
      } else for (const listener of this.notifications) listener(value.method, params);
      return;
    }
    if (typeof value.id !== 'number') return;
    const wait = this.pending.get(value.id); if (!wait) return;
    this.pending.delete(value.id); clearTimeout(wait.timer);
    if (value.error) wait.reject(new Error('Codex rejected the requested operation.'));
    else wait.resolve(record(value.result));
  }
  private write(value: RpcRecord) {
    if (this.closed) return;
    try {
      this.child.stdin.write(JSON.stringify(value) + '\n', error => { if (error) this.close(); });
    } catch { this.close(); }
  }
  request(method: string, params: RpcRecord = {}, timeout = 30_000): Promise<RpcRecord> {
    if (this.closed) return Promise.reject(new Error('The native Codex process is not running.'));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Codex did not answer the operation in time.')); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }
  notify(method: string, params?: RpcRecord) { this.write({ method, ...(params ? { params } : {}) }); }
  respond(id: string | number, result: RpcRecord) { this.write({ id, result }); }
  reject(id: string | number) { this.write({ id, error: { code: -32601, message: 'This native interaction is not supported by the desktop client.' } }); }
  async initialize() { await this.request('initialize', { clientInfo: { name: 'agent_office_desktop', title: 'Agent Office Desktop', version: '0.3.0' } }); this.notify('initialized'); }
  close() { if (!this.closed) { this.onExit(null); try { this.child.kill(); } catch { /* Pending operations already failed with a safe transport error. */ } } }
}
