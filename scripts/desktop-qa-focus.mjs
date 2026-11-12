import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

/** Foreground this test's own Electron window; never changes another app's focus. */
export async function focusDesktopQaWindow(application, page) {
  const browserWindow = await application.browserWindow(page);
  const own = await browserWindow.evaluate(window => {
    window.show(); window.focus(); window.webContents.focus();
    const handle = window.getNativeWindowHandle();
    return { windowId: window.id, xid: String(handle.length >= 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())) };
  });
  let x11;
  if (process.platform === 'linux' && process.env.AMP_DESKTOP_TEST_X11_FOCUS === '1') {
    assert.match(process.env.DISPLAY ?? '', /^:\d+(?:\.\d+)?$/, 'QA X11 focus requires a local display.');
    assert.match(own.xid, /^[1-9]\d*$/, 'QA window must have its own native X11 handle.');
    // The dummy Xorg QA display has no window manager. Electron/Chromium may
    // report DOM focus while XInputFocus still points elsewhere. Set only the
    // BrowserWindow obtained from this Electron application's own Page.
    x11 = JSON.parse(execFileSync('python3', ['-c', `import ctypes,json,sys
x=ctypes.CDLL('libX11.so.6')
x.XOpenDisplay.argtypes=[ctypes.c_char_p];x.XOpenDisplay.restype=ctypes.c_void_p
x.XSetInputFocus.argtypes=[ctypes.c_void_p,ctypes.c_ulong,ctypes.c_int,ctypes.c_ulong]
x.XRaiseWindow.argtypes=[ctypes.c_void_p,ctypes.c_ulong];x.XFlush.argtypes=[ctypes.c_void_p]
x.XGetInputFocus.argtypes=[ctypes.c_void_p,ctypes.POINTER(ctypes.c_ulong),ctypes.POINTER(ctypes.c_int)]
x.XCloseDisplay.argtypes=[ctypes.c_void_p]
d=x.XOpenDisplay(None)
if not d:raise RuntimeError('QA X11 display is unavailable')
try:
 w=int(sys.argv[1]);x.XRaiseWindow(d,w);x.XSetInputFocus(d,w,2,0);x.XFlush(d)
 actual=ctypes.c_ulong();revert=ctypes.c_int();x.XGetInputFocus(d,ctypes.byref(actual),ctypes.byref(revert))
 print(json.dumps({'ownWindow':w,'focusedWindow':actual.value,'matches':actual.value==w}))
finally:x.XCloseDisplay(d)`, own.xid], { encoding: 'utf8', timeout: 5000 }).trim());
    assert.equal(x11.matches, true, 'Only this QA Electron window must receive X11 focus.');
  }
  await page.bringToFront();
  return { windowId: own.windowId, ...(x11 ? { x11 } : {}) };
}

export async function focusDesktopQaPreview(application, page, resultId, buttonId) {
  const frame = page.frames().find(item => item.url().includes(`/results/${resultId}/preview`));
  assert.ok(frame, 'The saved product has its authenticated preview frame.');
  await frame.waitForLoadState('domcontentloaded');
  const focus = await focusDesktopQaWindow(application, page);
  if (buttonId) {
    await frame.locator(`#${buttonId}`).focus();
    await frame.evaluate(() => window.focus());
    await frame.waitForFunction(id => document.hasFocus() && document.activeElement === document.getElementById(id), buttonId, { timeout: 5000 });
  }
  return { frame, focus };
}

export async function desktopQaPreviewState(page, resultId) {
  const frame = page.frames().find(item => item.url().includes(`/results/${resultId}/preview`));
  return frame ? frame.evaluate(() => ({ readyState: document.readyState, documentFocused: document.hasFocus(), activeElementId: document.activeElement?.id ?? '', count: document.getElementById('count')?.textContent?.trim(), timeOrigin: performance.timeOrigin })) : { missingFrame: true };
}
