import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindPreviewUnloadGuard, confirmLeavePreview, hasUnsavedPreview, registerUnsavedPreview } from './preview-unsaved';

afterEach(() => { vi.unstubAllGlobals(); });
describe('preview unsaved-data navigation protection', () => {
  it('leaves without a prompt after every preview confirms its save', () => {
    const confirm = vi.fn(); vi.stubGlobal('window', { confirm });
    const release = registerUnsavedPreview(() => false);
    expect(confirmLeavePreview()).toBe(true); expect(confirm).not.toHaveBeenCalled(); release();
  });
  it('requires the owner choice before dropping a conflict/recovery copy and releases on unmount', () => {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true); vi.stubGlobal('window', { confirm });
    const release = registerUnsavedPreview(() => true);
    expect(hasUnsavedPreview()).toBe(true); expect(confirmLeavePreview()).toBe(false); expect(confirmLeavePreview()).toBe(true);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('not confirmed saved'));
    release(); expect(hasUnsavedPreview()).toBe(false);
  });
  it('blocks page unload only while actual registered data remains unconfirmed', () => {
    const target = new EventTarget();
    const unbind = bindPreviewUnloadGuard(target as unknown as Window);
    const pending = new Event('beforeunload', { cancelable: true });
    const release = registerUnsavedPreview(() => true);
    target.dispatchEvent(pending); expect(pending.defaultPrevented).toBe(true);
    release(); const saved = new Event('beforeunload', { cancelable: true }); target.dispatchEvent(saved); expect(saved.defaultPrevented).toBe(false);
    unbind();
  });
  it('reports an opaque stable exit token that changes for new edits and dirty-state transitions', () => {
    const target = new EventTarget(); const unbind = bindPreviewUnloadGuard(target as unknown as Window);
    let dirty = true, revision = 1;
    const release = registerUnsavedPreview(() => dirty, () => revision);
    const probe = () => { const detail: { dirty?: boolean; token?: string; armed?: boolean } = {}; target.dispatchEvent(new CustomEvent('office-preview-exit-check', { cancelable: true, detail })); return detail; };
    const initial = probe(); expect(initial).toEqual({ dirty: true, token: expect.any(String), armed: false });
    expect(initial.token).toMatch(/^[a-f0-9-]{36}$/); expect(probe()).toEqual(initial);
    ++revision; const edited = probe(); expect(edited.dirty).toBe(true); expect(edited.token).not.toBe(initial.token); expect(probe()).toEqual(edited);
    dirty = false; expect(probe().token).not.toBe(edited.token); expect(probe().dirty).toBe(false);
    release(); unbind();
  });
  it('allows one actual unload for an exact owner-approved snapshot and does not consume it during synthetic probes', () => {
    const target = new EventTarget(); const listen = vi.spyOn(target, 'addEventListener');
    const unbind = bindPreviewUnloadGuard(target as unknown as Window);
    const actualUnload = listen.mock.calls.find(([name]) => name === 'beforeunload')![1] as (event: BeforeUnloadEvent) => void;
    const release = registerUnsavedPreview(() => true, () => 1);
    const detail: { action?: string; expectedToken?: string; token?: string; armed?: boolean } = {};
    target.dispatchEvent(new CustomEvent('office-preview-exit-check', { cancelable: true, detail }));
    detail.action = 'arm-close'; detail.expectedToken = detail.token!;
    target.dispatchEvent(new CustomEvent('office-preview-exit-check', { cancelable: true, detail })); expect(detail.armed).toBe(true);
    const synthetic = new Event('beforeunload', { cancelable: true }); target.dispatchEvent(synthetic); expect(synthetic.defaultPrevented).toBe(true);
    const permitted = { isTrusted: true, preventDefault: vi.fn(), returnValue: '' }; actualUnload(permitted as unknown as BeforeUnloadEvent); expect(permitted.preventDefault).not.toHaveBeenCalled();
    const replay = { isTrusted: true, preventDefault: vi.fn(), returnValue: '' }; actualUnload(replay as unknown as BeforeUnloadEvent); expect(replay.preventDefault).toHaveBeenCalledOnce();
    release(); unbind();
  });
  it('invalidates an armed close when a new edit arrives or a fresh probe begins', () => {
    const target = new EventTarget(); const listen = vi.spyOn(target, 'addEventListener');
    const unbind = bindPreviewUnloadGuard(target as unknown as Window);
    const actualUnload = listen.mock.calls.find(([name]) => name === 'beforeunload')![1] as (event: BeforeUnloadEvent) => void;
    let revision = 1; const release = registerUnsavedPreview(() => true, () => revision);
    const probe = (action?: string, expectedToken?: string) => { const detail: { action?: string; expectedToken?: string; token?: string; armed?: boolean } = { ...(action ? { action } : {}), ...(expectedToken ? { expectedToken } : {}) }; target.dispatchEvent(new CustomEvent('office-preview-exit-check', { cancelable: true, detail })); return detail; };
    const initial = probe(); expect(probe('arm-close', initial.token).armed).toBe(true);
    ++revision; const changed = { isTrusted: true, preventDefault: vi.fn(), returnValue: '' }; actualUnload(changed as unknown as BeforeUnloadEvent); expect(changed.preventDefault).toHaveBeenCalledOnce();
    expect(probe('arm-close', initial.token).armed).toBe(false);
    const current = probe(); expect(probe('arm-close', current.token).armed).toBe(true); probe();
    const reprobed = { isTrusted: true, preventDefault: vi.fn(), returnValue: '' }; actualUnload(reprobed as unknown as BeforeUnloadEvent); expect(reprobed.preventDefault).toHaveBeenCalledOnce();
    release(); unbind();
  });
  it('fails closed without an armable token when a registered snapshot cannot be read', () => {
    const target = new EventTarget(); const unbind = bindPreviewUnloadGuard(target as unknown as Window);
    const release = registerUnsavedPreview(() => true, () => { throw new Error('Unavailable preview'); });
    const detail = { action: 'arm-close', expectedToken: '', dirty: false, token: 'old', armed: true };
    target.dispatchEvent(new CustomEvent('office-preview-exit-check', { cancelable: true, detail }));
    expect(detail).toMatchObject({ dirty: true, token: '', armed: false });
    release(); unbind();
  });
});
