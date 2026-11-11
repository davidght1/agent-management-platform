import { basename, isAbsolute } from 'node:path';

const authenticationHosts = new Set(['auth.openai.com', 'chatgpt.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com']);

export function officialAuthenticationUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && authenticationHosts.has(url.hostname.toLowerCase()) ? url.href : null;
  } catch { return null; }
}

/** External page links can open a browser, never a file or local service. */
export function externalWebsiteUrl(value: string): string | null {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (url.protocol !== 'https:' || url.username || url.password || !host || host === 'localhost' || host === '::1' || host === '::' || host.endsWith('.localhost') || /^127\./.test(host) || /^0\./.test(host) || /^::ffff:(?:7f[0-9a-f]{2}:|0:0$)/.test(host)) return null;
    return url.href;
  } catch { return null; }
}

export interface NativeAuthTerminalRequest { command: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv; }

/** The runtime removes provider billing overrides before asking the host to sign in. */
export function nativeSignInEnvironment(request: NativeAuthTerminalRequest, executablePath: string): NodeJS.ProcessEnv {
  return { ...request.env, ...(request.command === executablePath ? { ELECTRON_RUN_AS_NODE: '1' } : {}) };
}

/** Only the unmodified Claude CLI or its fixed sign-in action may open a terminal. */
export function validateAuthTerminalRequest(request: NativeAuthTerminalRequest, executablePath: string): void {
  const hasControl = (value: string) => Array.from(value).some(character => character.charCodeAt(0) < 32);
  if (!isAbsolute(request.command) || hasControl(request.command) || request.cwd !== undefined && (!isAbsolute(request.cwd) || hasControl(request.cwd))) throw new Error('Invalid native sign-in command.');
  if (request.args.some(hasControl)) throw new Error('Only the official Claude CLI or its fixed sign-in action can open a terminal.');
  const fixedAction = (args: string[]) => args.length === 0 || args.length === 2 && args[0] === 'auth' && args[1] === 'login';
  if (['claude', 'claude.exe'].includes(basename(request.command).toLowerCase())) {
    if (fixedAction(request.args)) return;
    throw new Error('Only the official Claude CLI or its fixed sign-in action can open a terminal.');
  }
  if (request.command === executablePath && request.args.length > 0) {
    const script = request.args[0]!;
    if (isAbsolute(script) && /[\\/]@anthropic-ai[\\/](?:claude-code|claude-agent-sdk)[\\/]/.test(script) && basename(script) === 'cli.js' && fixedAction(request.args.slice(1))) return;
    throw new Error('Only the official Claude CLI or its fixed sign-in action can open a terminal.');
  }
  throw new Error('The native sign-in runtime could not be verified.');
}

export function powershellSignInCommand(request: NativeAuthTerminalRequest): string {
  const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
  return `${request.cwd ? `Set-Location -LiteralPath ${quote(request.cwd)}; ` : ''}& ${quote(request.command)} ${request.args.map(quote).join(' ')}`;
}

const posixAuthEnvironmentKeys = new Set([
  'HOME', 'USER', 'LOGNAME', 'PATH', 'LANG', 'LANGUAGE',
  'TMPDIR', 'TMP', 'TEMP', 'TERM', 'COLORTERM',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
]);

/** Terminal servers can have stale credentials. Clear their environment at the CLI boundary. */
export function posixSignInInvocation(request: NativeAuthTerminalRequest, executablePath = process.execPath): { command: string; args: string[] } {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'xterm-256color' };
  for (const [key, value] of Object.entries(request.env ?? {})) {
    if ((!posixAuthEnvironmentKeys.has(key) && !/^LC_[A-Z_]+$/.test(key)) || value === undefined || value.length > 8192 || [...value].some(character => character.charCodeAt(0) < 32)) continue;
    if (/^(?:https?|all)_proxy$/i.test(key)) {
      try {
        const proxy = new URL(value);
        if (!['http:', 'https:', 'socks:', 'socks4:', 'socks5:', 'socks5h:'].includes(proxy.protocol) || proxy.username || proxy.password || proxy.search || proxy.hash || proxy.pathname && proxy.pathname !== '/') continue;
      } catch { continue; }
    }
    env[key] = value;
  }
  if (request.command === executablePath) env.ELECTRON_RUN_AS_NODE = '1';
  return { command: '/usr/bin/env', args: ['-i', ...Object.entries(env).map(([key, value]) => `${key}=${value}`), request.command, ...request.args] };
}

export function posixSignInCommand(request: NativeAuthTerminalRequest, executablePath = process.execPath): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const invocation = posixSignInInvocation(request, executablePath);
  return `${request.cwd ? `cd ${quote(request.cwd)} && ` : ''}${[invocation.command, ...invocation.args].map(quote).join(' ')}`;
}

export function macosSignInCommand(request: NativeAuthTerminalRequest, executablePath = process.execPath): string {
  const script = posixSignInCommand(request, executablePath).replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `tell application "Terminal" to do script "${script}"`;
}
