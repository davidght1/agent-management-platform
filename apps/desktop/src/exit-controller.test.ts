import { describe, expect, it, vi } from 'vitest';
import { closeGuardedWindow, createExitController, previewExitCheckScript, type PreviewExitSnapshot } from './exit-controller.js';

function decision() {
  let resolve: (value: boolean) => void = () => {};
  const promise = new Promise<boolean>(done => { resolve = done; });
  return { promise, resolve };
}

describe('asynchronous desktop exit decisions', () => {
  it('keeps asynchronous work responsive while one owner decision is pending and coalesces close/quit events', async () => {
    const answer = decision(), confirmExit = vi.fn(() => answer.promise), shutdown = vi.fn(async () => {}), quit = vi.fn();
    const controller = createExitController({ activeRunCount: () => 1, confirmExit, shutdown, quit });
    const close = controller.request(), beforeQuit = controller.request();
    expect(close).toBe(beforeQuit);
    let workTicks = 0;
    await new Promise<void>(done => setTimeout(() => { workTicks++; done(); }, 5));
    expect(workTicks).toBe(1); expect(confirmExit).toHaveBeenCalledTimes(1); expect(shutdown).not.toHaveBeenCalled();
    answer.resolve(false);
    expect(await close).toBe(false); expect(quit).not.toHaveBeenCalled(); expect(controller.isConfirmed()).toBe(false);
  });

  it('requires the pending owner decision even if active work completes before another close event', async () => {
    const answer = decision(); let active = 1;
    const quit = vi.fn(), shutdown = vi.fn(async () => {});
    const controller = createExitController({ activeRunCount: () => active, confirmExit: () => answer.promise, shutdown, quit });
    const first = controller.request(); await Promise.resolve(); active = 0;
    expect(controller.request()).toBe(first); expect(quit).not.toHaveBeenCalled();
    answer.resolve(false); expect(await first).toBe(false); expect(shutdown).not.toHaveBeenCalled();
  });

  it('shuts down and quits exactly once after the explicit Quit decision', async () => {
    const answer = decision(), confirmExit = vi.fn(() => answer.promise), shutdown = vi.fn(async () => {}), quit = vi.fn();
    const controller = createExitController({ activeRunCount: () => 2, confirmExit, shutdown, quit });
    const request = controller.request(); answer.resolve(true);
    expect(await request).toBe(true); expect(controller.isConfirmed()).toBe(true); expect(controller.isFinished()).toBe(true);
    expect(await controller.request()).toBe(true);
    expect(confirmExit).toHaveBeenCalledTimes(1); expect(shutdown).toHaveBeenCalledTimes(1); expect(quit).toHaveBeenCalledTimes(1);
  });

  it('lets an explicit idle close finish without opening a dialog and still waits for shutdown', async () => {
    const stop = decision(), confirmExit = vi.fn(async () => true), quit = vi.fn();
    const controller = createExitController({ activeRunCount: () => 0, confirmExit, shutdown: async () => { await stop.promise; }, quit });
    const request = controller.request(); await Promise.resolve();
    expect(confirmExit).not.toHaveBeenCalled(); expect(quit).not.toHaveBeenCalled();
    stop.resolve(true); expect(await request).toBe(true); expect(quit).toHaveBeenCalledTimes(1);
  });

  it('fails closed on dialog errors and permits a later separate owner decision', async () => {
    const confirmExit = vi.fn().mockRejectedValueOnce(new Error('Native dialog unavailable')).mockResolvedValueOnce(false);
    const shutdown = vi.fn(async () => {}), quit = vi.fn();
    const controller = createExitController({ activeRunCount: () => 1, confirmExit, shutdown, quit });
    expect(await controller.request()).toBe(false); expect(await controller.request()).toBe(false);
    expect(confirmExit).toHaveBeenCalledTimes(2); expect(shutdown).not.toHaveBeenCalled(); expect(quit).not.toHaveBeenCalled();
  });

  it('does not quit or reuse an old decision if shutdown fails', async () => {
    const confirmExit = vi.fn(async () => true), shutdown = vi.fn().mockRejectedValueOnce(new Error('Shutdown unavailable')).mockResolvedValueOnce(undefined), quit = vi.fn();
    const controller = createExitController({ activeRunCount: () => 1, confirmExit, shutdown, quit });
    expect(await controller.request()).toBe(false); expect(controller.isConfirmed()).toBe(false); expect(quit).not.toHaveBeenCalled();
    expect(await controller.request()).toBe(true); expect(confirmExit).toHaveBeenCalledTimes(2); expect(quit).toHaveBeenCalledTimes(1);
  });
});

// The native lifecycle must not turn an unload veto into a visible app whose
// database and model streams have already been shut down.
describe('window close before desktop shutdown', () => {
  it('waits for the actual window to close before shutting down or quitting', async () => {
    const closed = decision(), shutdown = vi.fn(async () => {}), quit = vi.fn();
    const controller = createExitController({ activeRunCount: () => 0, confirmExit: vi.fn(), closeWindow: () => closed.promise, shutdown, quit });
    const request = controller.request(); await Promise.resolve();
    expect(shutdown).not.toHaveBeenCalled(); expect(quit).not.toHaveBeenCalled();
    closed.resolve(true); expect(await request).toBe(true);
    expect(shutdown).toHaveBeenCalledOnce(); expect(quit).toHaveBeenCalledOnce();
  });

  it('leaves backend and active work running if Chromium prevents unload after task confirmation', async () => {
    const confirmExit = vi.fn(async () => true), closeWindow = vi.fn(async () => false), shutdown = vi.fn(async () => {}), quit = vi.fn();
    const controller = createExitController({ activeRunCount: () => 1, confirmExit, closeWindow, shutdown, quit });
    expect(await controller.request()).toBe(false); expect(controller.isConfirmed()).toBe(false);
    expect(shutdown).not.toHaveBeenCalled(); expect(quit).not.toHaveBeenCalled();
    expect(await controller.request()).toBe(false); expect(confirmExit).toHaveBeenCalledTimes(2);
  });
});

const dirty = (token = 'revision-1', armed = false): PreviewExitSnapshot => ({ documentId: 'document-1', dirty: true, token, armed });
const clean = (): PreviewExitSnapshot => ({ documentId: 'document-1', dirty: false, token: 'clean-1', armed: false });

describe('source-bound native preview exit permission', () => {
  it('keeps dirty input and the window intact when the owner chooses Keep working', async () => {
    const inspect = vi.fn(async () => dirty()), close = vi.fn(async () => true);
    expect(await closeGuardedWindow({ inspect, confirmDiscard: async () => false, close })).toBe(false);
    expect(inspect).toHaveBeenCalledOnce(); expect(close).not.toHaveBeenCalled();
  });

  it('arms exactly the approved snapshot and waits for the actual close', async () => {
    const initial = dirty(), inspect = vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(dirty('revision-1', true));
    const closed = decision(), close = vi.fn(() => closed.promise), confirmDiscard = vi.fn(async () => true);
    const request = closeGuardedWindow({ inspect, confirmDiscard, close });
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(inspect.mock.calls).toEqual([[], [initial]]);
    closed.resolve(true); expect(await request).toBe(true); expect(confirmDiscard).toHaveBeenCalledOnce();
  });

  it('does not reuse discard approval for new edits or another document', async () => {
    for (const changed of [dirty('revision-2'), { ...dirty('revision-1', true), documentId: 'document-2' }]) {
      const close = vi.fn(async () => true), inspect = vi.fn().mockResolvedValueOnce(dirty()).mockResolvedValueOnce(changed);
      expect(await closeGuardedWindow({ inspect, confirmDiscard: async () => true, close })).toBe(false);
      expect(close).not.toHaveBeenCalled();
    }
  });

  it('honors an actual unload veto caused by newer edits after arming', async () => {
    const inspect = vi.fn().mockResolvedValueOnce(dirty()).mockResolvedValueOnce(dirty('revision-1', true));
    expect(await closeGuardedWindow({ inspect, confirmDiscard: async () => true, close: async () => false })).toBe(false);
  });

  it('closes clean windows without prompting but rejects new unapproved dirty input', async () => {
    const confirmDiscard = vi.fn(async () => true), close = vi.fn(async () => true);
    const inspect = vi.fn().mockResolvedValueOnce(clean()).mockResolvedValueOnce(dirty());
    expect(await closeGuardedWindow({ inspect, confirmDiscard, close })).toBe(false);
    expect(confirmDiscard).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
    expect(await closeGuardedWindow({ inspect: async () => clean(), confirmDiscard, close })).toBe(true);
    expect(confirmDiscard).not.toHaveBeenCalled();
  });

  it('fails closed for missing UI contract, invalid tokens and inspection errors', async () => {
    for (const snapshot of [null, { ...dirty(), token: '' }, { ...dirty(), documentId: '' }]) {
      const close = vi.fn(async () => true), confirmDiscard = vi.fn(async () => true);
      expect(await closeGuardedWindow({ inspect: async () => snapshot, confirmDiscard, close })).toBe(false);
      expect(close).not.toHaveBeenCalled(); expect(confirmDiscard).not.toHaveBeenCalled();
    }
    await expect(closeGuardedWindow({ inspect: async () => { throw Error('Destroyed document'); }, confirmDiscard: async () => true, close: async () => true })).rejects.toThrow('Destroyed document');
  });

  it('builds a trusted-main-only browser probe without privileged renderer APIs', () => {
    const script = previewExitCheckScript('http://127.0.0.1:1234', dirty());
    expect(script).toContain("new CustomEvent('office-preview-exit-check'");
    expect(script).toContain("action: 'arm-close', expectedToken: approved.token");
    expect(script).toContain('approved.documentId !== documentId');
    expect(script).toContain("new Event('beforeunload', {cancelable: true})");
    expect(script).not.toMatch(/require\(|ipcRenderer|sessionToken|authToken/);
  });
});
