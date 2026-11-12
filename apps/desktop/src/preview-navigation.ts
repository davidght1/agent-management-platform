import type { WebContents } from 'electron';
import { externalWebsiteUrl } from './security.js';

export interface NavigationFrame {
  readonly frameTreeNodeId: number;
  readonly url: string;
  readonly parent: NavigationFrame | null;
}
export interface FrameNavigation {
  url: string;
  frame: NavigationFrame | null;
  initiator?: NavigationFrame | null;
  isMainFrame: boolean;
  isSameDocument?: boolean;
}

/** Match only this application's saved-code document route, never an external site. */
export function isSavedPreviewUrl(value: string, localOrigin: string): boolean {
  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname);
    return url.origin === localOrigin && /^\/api\/projects\/[^/]+\/results\/[^/]+\/preview\/?$/.test(path);
  } catch { return false; }
}

/** A frame node ID is stable across process swaps and is never reused by Chromium. */
export class SavedPreviewNavigationPolicy {
  private readonly protectedFrames = new Set<number>();
  constructor(readonly localOrigin: string, readonly mainFrameId: number) {}

  isProtected(frame: NavigationFrame | null | undefined): boolean {
    let current = frame;
    const visited = new Set<number>();
    try {
      while (current) {
        const id = current.frameTreeNodeId;
        if (!Number.isSafeInteger(id) || id <= 0 || visited.has(id) || visited.size >= 64) return true;
        visited.add(id);
        if (this.protectedFrames.has(id) || isSavedPreviewUrl(current.url, this.localOrigin)) {
          if (frame) this.protectedFrames.add(frame.frameTreeNodeId);
          return true;
        }
        current = current.parent;
      }
      return false;
    } catch { return true; } // Detached/unavailable sources do not gain navigation authority.
  }

  isTrustedMain(frame: NavigationFrame | null | undefined): boolean {
    if (!frame) return false;
    try {
      return frame.frameTreeNodeId === this.mainFrameId && !this.isProtected(frame) && new URL(frame.url).origin === this.localOrigin;
    } catch { return false; }
  }

  observe(navigation: FrameNavigation) {
    if (!navigation.isSameDocument && isSavedPreviewUrl(navigation.url, this.localOrigin)) {
      const id = navigation.frame?.frameTreeNodeId ?? (navigation.isMainFrame ? this.mainFrameId : undefined);
      if (id !== undefined) this.protectedFrames.add(id);
    }
  }

  blocks(navigation: FrameNavigation, redirect = false): boolean {
    if (navigation.isSameDocument) return false;
    if (this.isProtected(navigation.initiator)) return true;
    const savedTarget = isSavedPreviewUrl(navigation.url, this.localOrigin);
    if (!redirect && savedTarget && navigation.frame) {
      let trustedInitial = this.isTrustedMain(navigation.initiator);
      try {
        // Chromium may omit the initiator on a newly created parent-owned iframe.
        trustedInitial ||= !navigation.initiator && !navigation.isMainFrame &&
          ['', 'about:blank'].includes(navigation.frame.url) && this.isTrustedMain(navigation.frame.parent);
      } catch { return true; }
      if (trustedInitial) { this.observe(navigation); return false; }
    }
    if (this.isProtected(navigation.frame) || navigation.isMainFrame && this.protectedFrames.has(this.mainFrameId)) return true;
    if (savedTarget) return true; // Only the trusted Office parent may open a new saved preview.
    return !navigation.frame && !navigation.isMainFrame;
  }
}

/** The isolated world has no Node/IPC capability; it only requests ordinary main-frame navigation. */
export function trustedMainExternalLinksScript(localOrigin: string): string {
  return `(() => {
    if (window !== window.top || location.origin !== ${JSON.stringify(localOrigin)} || /^\\/api\\/projects\\/[^/]+\\/results\\/[^/]+\\/preview\\/?$/.test(location.pathname)) return;
    if (globalThis.__agentOfficeExternalLinksInstalled) return;
    globalThis.__agentOfficeExternalLinksInstalled = true;
    const navigate = event => {
      if (!event.isTrusted || event.defaultPrevented || (event.button !== 0 && event.button !== 1)) return;
      const anchor = event.composedPath().find(node => node instanceof HTMLAnchorElement);
      if (!anchor || anchor.target.toLowerCase() !== '_blank') return;
      let target; try { target = new URL(anchor.href, location.href); } catch { return; }
      if (target.protocol !== 'https:' || target.origin === location.origin) return;
      event.preventDefault();
      location.assign(target.href);
    };
    document.addEventListener('click', navigate, true);
    document.addEventListener('auxclick', navigate, true);
  })();`;
}

/** Navigation controls are in the native host, outside the untrusted preview document. */
export function installDesktopNavigationPolicy(contents: WebContents, localOrigin: string, openExternal: (url: string) => Promise<unknown>): SavedPreviewNavigationPolicy {
  const policy = new SavedPreviewNavigationPolicy(localOrigin, contents.mainFrame.frameTreeNodeId);
  contents.on('will-frame-navigate', event => { if (policy.blocks(event)) event.preventDefault(); });
  contents.on('will-redirect', event => { if (policy.blocks(event, true)) event.preventDefault(); });
  // Also records privileged parent loadURL/navigation APIs, which do not emit will-frame-navigate.
  contents.on('did-start-navigation', event => policy.observe(event));
  contents.on('will-navigate', event => {
    let internal = false;
    try { internal = new URL(event.url).origin === localOrigin; } catch { /* Deny unknown navigation. */ }
    if (internal) return;
    event.preventDefault();
    if (policy.isProtected(event.frame) || policy.isProtected(event.initiator)) return;
    if (!policy.isTrustedMain(event.frame) || !policy.isTrustedMain(event.initiator)) return;
    const target = externalWebsiteUrl(event.url);
    if (target) void openExternal(target).catch(() => {});
  });
  // No source frame is supplied here, and no-referrer can hide the source. Never
  // turn an unidentifiable popup into a privileged OS browser launch.
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('dom-ready', () => {
    if (!policy.isTrustedMain(contents.mainFrame)) return;
    void contents.executeJavaScriptInIsolatedWorld(1001, [{ code: trustedMainExternalLinksScript(localOrigin) }]).catch(() => {});
  });
  return policy;
}
