interface EmbeddedAsset { body: string; contentType: string; encoding?: 'base64'; }
declare const __OFFICE_ASSETS__: Record<string, EmbeddedAsset> | undefined;

/** Replaced at build time with the exact Vite output. No secrets enter the client bundle. */
export function serveAsset(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const assets = typeof __OFFICE_ASSETS__ === 'undefined' ? {} : __OFFICE_ASSETS__;
  const asset = assets[url.pathname] ?? (!url.pathname.includes('.') ? assets['/index.html'] : undefined);
  if (!asset) return null;
  const body = asset.encoding === 'base64'
    ? Uint8Array.from(atob(asset.body), (character) => character.charCodeAt(0))
    : asset.body;
  return new Response(request.method === 'HEAD' ? null : body, { headers: {
    'content-type': asset.contentType,
    'cache-control': url.pathname.startsWith('/assets/') ? 'private, max-age=31536000, immutable' : 'private, no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' https:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'",
  }});
}
