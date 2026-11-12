import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as processes from './process.js';
import { CodexRpc } from './rpc.js';

const transports: CodexRpc[] = [];
afterEach(async () => { for (const rpc of transports.splice(0)) { rpc.close(); await rpc.stopped; } vi.restoreAllMocks(); });

function fixture() {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, kill: vi.fn(() => { queueMicrotask(() => child.emit('close', null)); return true; }) });
  vi.spyOn(processes, 'startProcess').mockReturnValue(child as unknown as ChildProcessWithoutNullStreams);
  const rpc = new CodexRpc({ command: 'controlled-native-protocol-fixture', args: [] }); transports.push(rpc);
  const exits = vi.fn(), notifications = vi.fn(), requests = vi.fn();
  rpc.exits.add(exits); rpc.notifications.add(notifications); rpc.requests.add(requests);
  return { rpc, child, stdin, stdout, exits, notifications, requests };
}
const pipeError = () => Object.assign(new Error('Private native transport detail must not be returned.'), { code: 'EPIPE' });

describe('native Codex RPC broken-pipe lifecycle', () => {
  it('fails all pending operations promptly, reaps its child and ignores buffered messages after stdin EPIPE', async () => {
    const { rpc, child, stdin, stdout, exits, notifications, requests } = fixture();
    const first = rpc.request('thread/start').catch(error => error as Error), second = rpc.request('turn/start').catch(error => error as Error);
    expect(() => stdin.emit('error', pipeError())).not.toThrow();
    stdout.write('{"id":1,"result":{"thread":{"id":"late-success"}}}\n');
    for (const pending of [first, second]) {
      const result = await pending;
      expect(result).toBeInstanceOf(Error); expect((result as Error).message).toBe('The native Codex process stopped.');
    }
    await rpc.stopped;
    expect(child.kill).toHaveBeenCalledOnce(); expect(exits).toHaveBeenCalledOnce();
    stdout.write('{"method":"turn/completed","params":{"turn":{"status":"completed"}}}\n');
    stdout.write('{"id":900,"method":"item/commandExecution/requestApproval","params":{}}\n');
    expect(notifications).not.toHaveBeenCalled(); expect(requests).not.toHaveBeenCalled();
    await expect(rpc.request('account/read')).rejects.toThrow('not running');
  });

  it('handles a delayed write error and late approval reply after the owned process is closed', async () => {
    const { rpc, child, stdin, exits } = fixture();
    const pending = rpc.request('turn/interrupt').catch(error => error as Error);
    let physicallyStopped = false; void rpc.stopped.then(() => { physicallyStopped = true; });
    rpc.close();
    expect(physicallyStopped).toBe(false);
    expect(() => { stdin.emit('error', pipeError()); rpc.respond(900, { decision: 'decline' }); rpc.reject(901); rpc.notify('initialized'); }).not.toThrow();
    expect((await pending as Error).message).toBe('The native Codex process stopped.');
    await rpc.stopped;
    expect(child.kill).toHaveBeenCalledOnce(); expect(exits).toHaveBeenCalledOnce();
  });

  it('keeps ordinary backpressure writable and preserves an authoritative successful response', async () => {
    const { rpc, stdin, stdout, exits } = fixture();
    vi.spyOn(stdin, 'write').mockReturnValue(false);
    const pending = rpc.request('thread/start');
    stdout.write('{"id":1,"result":{"thread":{"id":"verified-thread"}}}\n');
    await expect(pending).resolves.toEqual({ thread: { id: 'verified-thread' } });
    expect(exits).not.toHaveBeenCalled();
    rpc.close(); await rpc.stopped;
    expect(exits).toHaveBeenCalledOnce();
  });

  it.each(['request', 'notify', 'respond', 'reject'] as const)('contains a synchronous %s write failure and visibly terminates pending work', async operation => {
    const { rpc, child, stdin, exits } = fixture();
    const pending = rpc.request('thread/start').catch(error => error as Error);
    vi.spyOn(stdin, 'write').mockImplementation(() => { throw pipeError(); });
    let failedRequest: Promise<unknown> | undefined;
    expect(() => {
      if (operation === 'request') failedRequest = rpc.request('turn/start').catch(error => error as Error);
      else if (operation === 'notify') rpc.notify('initialized');
      else if (operation === 'respond') rpc.respond(900, { decision: 'decline' });
      else rpc.reject(900);
    }).not.toThrow();
    expect((await pending as Error).message).toBe('The native Codex process stopped.');
    if (failedRequest) expect((await failedRequest as Error).message).toBe('The native Codex process stopped.');
    await rpc.stopped;
    expect(child.kill).toHaveBeenCalledOnce(); expect(exits).toHaveBeenCalledOnce();
  });

  it('handles an asynchronous write callback failure before the child close event', async () => {
    const { rpc, child, stdin, exits } = fixture();
    vi.spyOn(stdin, 'write').mockImplementation((_chunk, callback) => { queueMicrotask(() => (callback as (error: Error) => void)(pipeError())); return true; });
    await expect(rpc.request('thread/start')).rejects.toThrow('The native Codex process stopped.');
    await rpc.stopped;
    expect(child.kill).toHaveBeenCalledOnce(); expect(exits).toHaveBeenCalledOnce();
  });
});
