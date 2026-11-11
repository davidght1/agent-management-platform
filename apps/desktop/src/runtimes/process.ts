import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';

export interface DesktopCommand { command: string; args: string[]; }
// __filename survives the Electron CJS bundle. In source ESM/tests, resolve
// installed packages from the workspace without relying on import.meta in CJS.
const require = createRequire(typeof __filename === 'string' ? __filename : resolve(process.cwd(), 'package.json'));

/** The native subscription lanes must not inherit paid provider overrides. */
export function subscriptionEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const key of Object.keys(env)) {
    if (/^(?:OPENAI_.+|ANTHROPIC_.+|CODEX_(?:API_KEY|ACCESS_TOKEN|CHATGPT_BASE_URL)|CLAUDE_CODE_(?:(?:API_KEY|OAUTH_TOKEN|SESSION_ACCESS_TOKEN|HOST_SESSION_ID|AUTH_TOKEN)(?:_.+)?|CUSTOM_OAUTH_URL|OAUTH_CLIENT_ID|USE_.+|PROVIDER|BASE_URL)|AWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)|GOOGLE_APPLICATION_CREDENTIALS|AZURE_OPENAI_API_KEY)$/i.test(key)) delete env[key];
  }
  return env;
}

function packageRoot(name: string): string | null {
  for (const entry of [`${name}/package.json`, name]) {
    try {
      let directory = dirname(require.resolve(entry));
      for (let count = 0; count < 5; count++) {
        const file = join(directory, 'package.json');
        if (existsSync(file)) {
          const manifest = JSON.parse(readFileSync(file, 'utf8')) as { name?: string };
          if (manifest.name === name || name.startsWith('@openai/codex-') && manifest.name === '@openai/codex') return directory;
        }
        const parent = dirname(directory); if (parent === directory) break; directory = parent;
      }
    } catch { /* A native installation may be available on PATH instead. */ }
  }
  return null;
}

function executable(file: string): DesktopCommand {
  const extension = extname(file).toLowerCase();
  return ['.js', '.mjs', '.cjs'].includes(extension)
    ? { command: process.execPath, args: [file] }
    : { command: file, args: [] };
}

function pathExecutable(name: string): string | null {
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.com`] : [name];
  for (const directory of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')) {
    if (!directory) continue;
    for (const candidate of names) { const file = join(directory, candidate); if (existsSync(file)) return resolve(file); }
  }
  return null;
}

/** Resolve bundled official packages or native executables; never invoke a shell. */
export function findDesktopCommand(provider: 'codex' | 'claude-code', explicitPath?: string): DesktopCommand | null {
  if (explicitPath) return isAbsolute(explicitPath) && existsSync(explicitPath) ? executable(explicitPath) : null;
  if (provider === 'codex') {
    const native = packageRoot(`@openai/codex-${process.platform}-${process.arch}`);
    const architecture = process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'aarch64' : '';
    const target = process.platform === 'win32' ? `${architecture}-pc-windows-msvc` : process.platform === 'darwin' ? `${architecture}-apple-darwin` : `${architecture}-unknown-linux-musl`;
    if (native && architecture) for (const location of ['bin', 'codex']) {
      const binary = join(native, 'vendor', target, location, process.platform === 'win32' ? 'codex.exe' : 'codex');
      if (existsSync(binary)) return executable(binary);
    }
    const root = packageRoot('@openai/codex');
    if (root && existsSync(join(root, 'bin/codex.js'))) return executable(join(root, 'bin/codex.js'));
  } else {
    for (const name of ['@anthropic-ai/claude-agent-sdk', '@anthropic-ai/claude-code']) {
      const root = packageRoot(name); if (!root) continue;
      for (const relative of ['cli.js', 'cli.mjs', 'vendor/claude.exe', 'vendor/claude']) {
        const file = join(root, relative); if (existsSync(file)) return executable(file);
      }
      // SDK native distributions use a platform-specific optional package.
      const platform = process.platform === 'win32' ? 'win32' : process.platform;
      for (const prefix of ['claude-agent-sdk', 'claude-code']) {
        const native = packageRoot(`@anthropic-ai/${prefix}-${platform}-${process.arch}`);
        if (native) for (const relative of ['claude.exe', 'claude', 'bin/claude.exe', 'bin/claude']) {
          const file = join(native, relative); if (existsSync(file)) return executable(file);
        }
      }
    }
  }
  const file = pathExecutable(provider === 'codex' ? 'codex' : 'claude');
  return file ? executable(file) : null;
}

export function startProcess(command: DesktopCommand, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): ChildProcessWithoutNullStreams {
  return spawn(command.command, [...command.args, ...args], {
    ...options, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...subscriptionEnvironment(options.env), ...(command.command === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
  });
}

export async function commandOutput(command: DesktopCommand, args: string[], env?: NodeJS.ProcessEnv, timeout = 12_000): Promise<{ code: number; stdout: string }> {
  return new Promise((resolveResult, reject) => {
    const child = startProcess(command, args, env ? { env } : {});
    let stdout = '', finished = false;
    const finish = (error?: Error, code = 1) => {
      if (finished) return; finished = true; clearTimeout(timer);
      if (error) { child.kill(); reject(error); } else resolveResult({ code, stdout });
    };
    const timer = setTimeout(() => finish(new Error('The native tool did not answer in time.')), timeout);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); if (stdout.length > 1_000_000) finish(new Error('The native tool returned too much status data.')); });
    // Deliberately do not return stderr: authentication commands can include secrets.
    child.stderr.resume();
    child.on('error', () => finish(new Error('The native tool could not be started.')));
    child.on('close', code => finish(undefined, code ?? 1));
  });
}

export function isOfficialAuthUrl(value: string, provider: 'codex' | 'claude-code'): boolean {
  try {
    const url = new URL(value);
    const hosts = provider === 'codex' ? ['auth.openai.com', 'chatgpt.com'] : ['claude.ai', 'claude.com', 'platform.claude.com'];
    return url.protocol === 'https:' && !url.username && !url.password && hosts.includes(url.hostname.toLowerCase()) && (!url.port || url.port === '443');
  } catch { return false; }
}
