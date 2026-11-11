import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import type { DesktopOllamaEngineStatus } from '@amp/office-contracts';
import { compareOllamaVersions, fetchOfficialOllamaAsset, fetchOfficialOllamaRelease, type OfficialOllamaRelease } from './official-ollama.js';

const GiB = 1024 ** 3, headroom = 512 * 1024 ** 2;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const revisionIdPattern = /^\d+\.\d+\.\d+-(?:x64|arm64)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
class EngineFailure extends Error {}
class SignatureDiagnosticFailure extends Error {}
interface Revision { id: string; version: string; archiveSha256: string; executableSha256: string; signatureVerified: true; }
interface Pointer { format: 1; current: Revision; previous?: Revision; }
export interface ManagedOllamaProcess { pid: number; alive(): boolean; stop(): Promise<void>; }
export interface ManagedOllamaSpawnInfo { pid: number; executable: string; baseUrl: string; modelsDirectory: string; environment: Record<string, string>; }
/** Public certificate/verification facts only; no native credentials or raw stderr. */
export interface OllamaSignatureDiagnostic {
  status: string;
  statusMessage: string;
  subject: string;
  issuer: string;
  thumbprint: string;
  notBefore: string;
  notAfter: string;
  timestampSubject: string;
  failureId: string;
  stderr: string;
  organization?: string;
  verified: boolean;
}
export interface ManagedOllamaOptions {
  directory: string;
  platform: string;
  arch: string;
  isIdle: () => boolean | Promise<boolean>;
  fetcher?: typeof fetch;
  onSpawn?: (info: ManagedOllamaSpawnInfo) => void;
  onSignatureVerification?: (info: OllamaSignatureDiagnostic) => void;
  /** Trusted protocol fixtures only; production composition supplies none. */
  testDependencies?: {
    release?: () => Promise<OfficialOllamaRelease>;
    extract?: (archive: string, destination: string, signal: AbortSignal) => Promise<void>;
    verifyExecutable?: (executable: string, signal: AbortSignal) => Promise<void>;
    spawn?: (executable: string, cwd: string, environment: NodeJS.ProcessEnv) => Promise<ManagedOllamaProcess>;
    freePort?: () => Promise<number>;
    health?: (baseUrl: string, version: string, process: ManagedOllamaProcess, signal: AbortSignal) => Promise<void>;
    availableBytes?: () => Promise<number>;
  };
}
export interface ManagedOllama {
  status(): DesktopOllamaEngineStatus;
  baseUrl(): string | undefined;
  initialize(): Promise<void>;
  check(): Promise<void>;
  install(): Promise<void>;
  start(): Promise<void>;
  cancel(): Promise<void>;
  dispose(): Promise<void>;
  applying(): boolean;
}

/** Validate central-directory paths/attributes before any platform extraction. */
export async function inspectOllamaZip(archive: string): Promise<{ expandedBytes: number; files: number }> {
  const handle = await open(archive, 'r');
  try {
    const size = (await handle.stat()).size;
    if (size < 22 || size > 8 * GiB) throw new Error('The portable archive size is unsupported.');
    const tail = Buffer.alloc(Math.min(size, 65_557)); await handle.read(tail, 0, tail.length, size - tail.length);
    let end = -1;
    for (let index = tail.length - 22; index >= 0; index--) if (tail.readUInt32LE(index) === 0x06054b50 && index + 22 + tail.readUInt16LE(index + 20) === tail.length) { end = index; break; }
    if (end < 0 || tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6)) throw new Error('Unsupported ZIP directory.');
    let files = tail.readUInt16LE(end + 10), length = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16);
    if (files === 0xffff || length === 0xffffffff || offset === 0xffffffff) {
      const locator = Buffer.alloc(20), zip64 = Buffer.alloc(56);
      await handle.read(locator, 0, 20, size - tail.length + end - 20);
      if (locator.readUInt32LE(0) !== 0x07064b50 || locator.readUInt32LE(4) || locator.readUInt32LE(16) !== 1) throw new Error('Unsupported ZIP64 directory.');
      const location = Number(locator.readBigUInt64LE(8)); if (!Number.isSafeInteger(location) || location < 0 || location + 56 > size) throw new Error('Invalid ZIP64 location.');
      await handle.read(zip64, 0, 56, location);
      if (zip64.readUInt32LE(0) !== 0x06064b50 || zip64.readUInt32LE(16) || zip64.readUInt32LE(20)) throw new Error('Invalid ZIP64 directory.');
      files = Number(zip64.readBigUInt64LE(32)); length = Number(zip64.readBigUInt64LE(40)); offset = Number(zip64.readBigUInt64LE(48));
    }
    if (!Number.isSafeInteger(files) || !files || files > 20_000 || length > 32 * 1024 ** 2 || offset < 0 || offset + length > size) throw new Error('The portable archive directory is too large.');
    const directory = Buffer.alloc(length); await handle.read(directory, 0, length, offset);
    const paths = new Set<string>(); let cursor = 0, expandedBytes = 0;
    for (let entry = 0; entry < files; entry++) {
      if (cursor + 46 > length || directory.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid ZIP entry.');
      const flags = directory.readUInt16LE(cursor + 8), method = directory.readUInt16LE(cursor + 10), nameBytes = directory.readUInt16LE(cursor + 28), extraBytes = directory.readUInt16LE(cursor + 30), commentBytes = directory.readUInt16LE(cursor + 32), attributes = directory.readUInt32LE(cursor + 38);
      let expanded = directory.readUInt32LE(cursor + 24), compressed = directory.readUInt32LE(cursor + 20);
      const endEntry = cursor + 46 + nameBytes + extraBytes + commentBytes;
      if (endEntry > length || flags & 1 || ![0, 8].includes(method) || ((attributes >>> 16) & 0xf000) === 0xa000 || attributes & 0x400) throw new Error('Unsupported or linked ZIP entry.');
      const name = new TextDecoder('utf-8', { fatal: true }).decode(directory.subarray(cursor + 46, cursor + 46 + nameBytes)).replaceAll('\\', '/');
      const parts = name.replace(/\/$/, '').split('/');
      if (!name || name.startsWith('/') || name.includes(':') || [...name].some(character => character.charCodeAt(0) < 32) || parts.some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error('Unsafe ZIP path.');
      const canonical = parts.join('/').toLowerCase(); if (paths.has(canonical)) throw new Error('Duplicate ZIP path.'); paths.add(canonical);
      if (expanded === 0xffffffff || compressed === 0xffffffff) {
        let extra = cursor + 46 + nameBytes, found = false;
        while (extra + 4 <= cursor + 46 + nameBytes + extraBytes) {
          const kind = directory.readUInt16LE(extra), bytes = directory.readUInt16LE(extra + 2); extra += 4;
          if (extra + bytes > cursor + 46 + nameBytes + extraBytes) throw new Error('Invalid ZIP64 extra field.');
          if (kind === 1) { let position = extra; if (expanded === 0xffffffff) { if (position + 8 > extra + bytes) throw new Error('Missing ZIP64 length.'); expanded = Number(directory.readBigUInt64LE(position)); position += 8; } if (compressed === 0xffffffff) { if (position + 8 > extra + bytes) throw new Error('Missing ZIP64 length.'); compressed = Number(directory.readBigUInt64LE(position)); } found = true; break; } extra += bytes;
        }
        if (!found) throw new Error('Missing ZIP64 metadata.');
      }
      expandedBytes += expanded;
      if (!Number.isSafeInteger(expanded) || expanded > 4 * GiB || expandedBytes > 16 * GiB || expanded > Math.max(1, compressed) * 1_000) throw new Error('The expanded archive is too large.');
      cursor = endEntry;
    }
    if (cursor !== length) throw new Error('Unexpected ZIP directory data.');
    return { expandedBytes, files };
  } finally { await handle.close(); }
}

const extractScript = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem
$root=[IO.Path]::GetFullPath($env:AMP_OLLAMA_DEST); $prefix=$root.TrimEnd('\\')+'\\'; $zip=[IO.Compression.ZipFile]::OpenRead($env:AMP_OLLAMA_ZIP)
try { foreach($entry in $zip.Entries) { $target=[IO.Path]::GetFullPath([IO.Path]::Combine($root,$entry.FullName)); if(!$target.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe archive path' }; if((($entry.ExternalAttributes -shr 16) -band 61440) -eq 40960 -or ($entry.ExternalAttributes -band 1024)) { throw 'Linked archive entry' } } } finally { $zip.Dispose() }
Expand-Archive -LiteralPath $env:AMP_OLLAMA_ZIP -DestinationPath $root -Force
foreach($item in Get-ChildItem -LiteralPath $root -Recurse -Force) { if($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Extracted reparse point' } }`;
const signatureScript = String.raw`$ErrorActionPreference='Stop'
$result=@{status='VerificationUnavailable';statusMessage='';failureId='';subject='';issuer='';thumbprint='';notBefore='';notAfter='';timestampSubject=''}
try { [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false) } catch { $result.failureId='ConsoleEncoding: '+$_.FullyQualifiedErrorId; $result.statusMessage=$_.Exception.Message }
try {
  $signature=Get-AuthenticodeSignature -LiteralPath $env:AMP_OLLAMA_EXE; $certificate=$signature.SignerCertificate
  $result.status=$signature.Status.ToString(); $result.statusMessage=$signature.StatusMessage
  if($certificate) { $result.subject=$certificate.Subject; $result.issuer=$certificate.Issuer; $result.thumbprint=$certificate.Thumbprint; $result.notBefore=$certificate.NotBefore.ToUniversalTime().ToString('o'); $result.notAfter=$certificate.NotAfter.ToUniversalTime().ToString('o') }
  if($signature.TimeStamperCertificate) { $result.timestampSubject=$signature.TimeStamperCertificate.Subject }
} catch { $result.status='VerificationUnavailable'; $result.statusMessage=$_.Exception.Message; $result.failureId=$_.FullyQualifiedErrorId }
# Avoid a Utility-module dependency while reporting Security-module failures.
function JsonString($value) { $text=[string]$value; for($i=0;$i -lt 32;$i++) { $text=$text.Replace([string][char]$i,' ') }; return '"'+$text.Replace('\','\\').Replace('"','\"')+'"' }
$parts=@(); foreach($key in $result.Keys) { $parts+=(JsonString $key)+':'+(JsonString $result[$key]) }; [Console]::Out.WriteLine('{'+($parts -join ',')+'}')`;
const stopScript = `$ErrorActionPreference='Stop'; $owned=Get-Process -Id ([int]$env:AMP_OLLAMA_PID) -ErrorAction SilentlyContinue; if(!$owned) { exit 0 }; if($owned.Path -ne $env:AMP_OLLAMA_EXE -or [Math]::Abs(($owned.StartTime.ToUniversalTime()-[DateTime]::Parse($env:AMP_OLLAMA_STARTED).ToUniversalTime()).TotalSeconds) -gt 10) { throw 'Process ownership could not be verified' }; & ([IO.Path]::Combine($env:SystemRoot,'System32','taskkill.exe')) /PID $env:AMP_OLLAMA_PID /T /F | Out-Null; if($LASTEXITCODE -ne 0) { throw 'The owned process tree did not stop' }`;
const portScript = `$ErrorActionPreference='Stop'; $listeners=@(Get-NetTCPConnection -State Listen -LocalPort ([int]$env:AMP_OLLAMA_PORT) -ErrorAction SilentlyContinue); if(!$listeners -or @($listeners | Where-Object { $_.LocalAddress -ne '127.0.0.1' -or $_.OwningProcess -ne [int]$env:AMP_OLLAMA_PID }).Count) { throw 'The listener is not owned by the managed process' }`;
/** WinPS 5 must not autoload incompatible modules inherited from a pwsh 7 host. */
export function windowsPowerShellEnvironment(base: NodeJS.ProcessEnv = process.env, additional: Record<string, string> = {}): NodeJS.ProcessEnv {
  const systemRootKey = Object.keys(base).find(key => key.toLowerCase() === 'systemroot');
  const systemRoot = systemRootKey ? base[systemRootKey] ?? 'C:\\Windows' : 'C:\\Windows';
  if (!/^[a-z]:[\\/]/i.test(systemRoot)) throw new Error('The Windows system directory is invalid.');
  const environment = { ...base, ...additional };
  for (const key of Object.keys(environment)) if (key.toLowerCase() === 'psmodulepath') delete environment[key];
  environment.PSModulePath = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules');
  return environment;
}
async function powershell(script: string, environment: Record<string, string>, signal?: AbortSignal, timeout = 60_000): Promise<void> {
  await new Promise<void>((done, reject) => {
    const child = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { shell: false, windowsHide: true, stdio: 'ignore', env: windowsPowerShellEnvironment(process.env, environment) });
    const stop = () => child.kill(); const timer = setTimeout(stop, timeout); signal?.addEventListener('abort', stop, { once: true });
    child.once('error', () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); reject(new Error('Windows verification could not start.')); });
    child.once('close', code => { clearTimeout(timer); signal?.removeEventListener('abort', stop); if (code === 0 && !signal?.aborted) done(); else reject(new Error('Windows verification or extraction failed.')); });
    if (signal?.aborted) stop();
  });
}
export function normalizeOllamaSignatureResult(value: unknown): OllamaSignatureDiagnostic {
  const record = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
  const field = (name: string) => typeof record[name] === 'string' ? [...record[name] as string].filter(character => character.charCodeAt(0) >= 32).join('').slice(0, 2_000) : '';
  const statuses = new Set(['Valid', 'UnknownError', 'NotSigned', 'HashMismatch', 'NotTrusted', 'NotSupportedFileFormat', 'Incompatible', 'VerificationUnavailable']);
  const status = statuses.has(field('status')) ? field('status') : 'VerificationUnavailable', subject = field('subject');
  const organization = /(?:^|,\s*)O=(?:"([^"]*)"|([^,]*))/.exec(subject);
  return { status, statusMessage: field('statusMessage'), subject, issuer: field('issuer'), thumbprint: field('thumbprint'), notBefore: field('notBefore'), notAfter: field('notAfter'), timestampSubject: field('timestampSubject'), failureId: field('failureId'), stderr: field('stderr'), ...(organization ? { organization: organization[1] ?? organization[2] ?? '' } : {}), verified: status === 'Valid' && /(^|, )O=Ollama Inc\.(,|$)/.test(subject) };
}
/** Native-host QA only; its file path is never exposed through renderer/HTTP input. */
export async function signatureDiagnostic(executable: string, signal: AbortSignal): Promise<OllamaSignatureDiagnostic> {
  let stderr = '';
  try {
    const output = await new Promise<string>((done, reject) => {
      const child = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(signatureScript, 'utf16le').toString('base64')], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: windowsPowerShellEnvironment(process.env, { AMP_OLLAMA_EXE: executable }) });
      let stdout = '', failure = ''; const stop = () => { failure = signal.aborted ? 'Verification cancelled.' : 'Windows signature verification timed out.'; child.kill(); };
      const timer = setTimeout(stop, 30_000); signal.addEventListener('abort', stop, { once: true }); child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => { stdout += chunk; if (stdout.length > 64 * 1024) { failure = 'Windows verification returned oversized public diagnostic data.'; child.kill(); } });
      child.stderr.setEncoding('utf8'); child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(0, 8_192); });
      child.once('error', () => { clearTimeout(timer); signal.removeEventListener('abort', stop); reject(new SignatureDiagnosticFailure('Windows signature verification could not start.')); });
      child.once('close', code => { clearTimeout(timer); signal.removeEventListener('abort', stop); if (!failure && code === 0 && !signal.aborted) done(stdout); else reject(new SignatureDiagnosticFailure(failure || `Windows signature verification exited with code ${typeof code === 'number' ? code : 'unknown'}.`)); });
      if (signal.aborted) stop();
    });
    try { return normalizeOllamaSignatureResult({ ...JSON.parse(output.replace(/^\uFEFF/, '').trim()) as Record<string, unknown>, stderr }); }
    catch { return normalizeOllamaSignatureResult({ status: 'VerificationUnavailable', failureId: 'InvalidStructuredOutput', statusMessage: 'Windows signature verification returned invalid structured diagnostic data.', stderr }); }
  } catch (error) { return normalizeOllamaSignatureResult({ status: 'VerificationUnavailable', failureId: 'NativeHostInvocation', statusMessage: error instanceof SignatureDiagnosticFailure ? error.message : 'Windows signature verification was unavailable.', stderr }); }
}
async function hashFile(file: string) { const hash = createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk); return hash.digest('hex'); }
async function freePort() { const server = createServer(); await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); }); const address = server.address(); const port = typeof address === 'object' && address ? address.port : 0; await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); return port; }
const wait = (milliseconds: number) => new Promise<void>(done => setTimeout(done, milliseconds));

export function createManagedOllama(options: ManagedOllamaOptions): ManagedOllama {
  if (!isAbsolute(options.directory)) throw new Error('The managed model engine path must be absolute.');
  const supported = options.platform === 'win32' && ['x64', 'arm64'].includes(options.arch);
  const versions = join(options.directory, 'versions'), models = join(options.directory, 'models'), pointerFile = join(options.directory, 'active.json');
  const retryFile = join(options.directory, 'update-retry.json');
  const dependencies = options.testDependencies ?? {}, fetcher = options.fetcher ?? fetch;
  let view: DesktopOllamaEngineStatus = { supported, mode: 'external', status: 'not-installed', message: supported ? 'Use your existing Ollama, or explicitly set up an app-managed portable engine.' : 'Managed portable setup is available on Windows x64 and arm64. Existing external Ollama is preserved.' };
  type Server = { process: ManagedOllamaProcess; baseUrl: string; revisionId: string };
  let pointer: Pointer | null = null, latest: OfficialOllamaRelease | null = null, owned: Server | null = null;
  const allOwned = new Set<Server>(), cancellations = new Set<AbortController>();
  let operation: Promise<void> | null = null, startup: Promise<void> | null = null, disposed = false, activating = false;
  const checks = new Set<Promise<void>>();
  let failures = 0;
  const set = (status: DesktopOllamaEngineStatus['status'], message: string) => { view = { ...view, status, message }; };
  const available = dependencies.availableBytes ?? (async () => { const info = await statfs(options.directory); return info.bavail * info.bsize; });
  async function saveRetry() {
    if (!view.updateRetryAt) { await rm(retryFile, { force: true }); return; }
    const temporary = `${retryFile}.${randomUUID()}.tmp`; await writeFile(temporary, JSON.stringify({ format: 1, failures, retryAt: view.updateRetryAt, error: view.updateError }), { mode: 0o600, flag: 'wx' }); await rename(temporary, retryFile);
  }
  async function loadRetry() {
    try { const value = JSON.parse(await readFile(retryFile, 'utf8')) as { format?: number; failures?: number; retryAt?: string; error?: string }; if (value.format !== 1 || !Number.isInteger(value.failures) || value.failures! < 0 || value.failures! > 6 || !value.retryAt || !Number.isFinite(Date.parse(value.retryAt)) || typeof value.error !== 'string' || value.error.length > 800) throw new Error('Invalid retry state.'); failures = value.failures!; view = { ...view, updateRetryAt: value.retryAt, updateError: value.error }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') view = { ...view, updateRetryAt: new Date(Date.now() + 6 * 60 * 60_000).toISOString(), updateError: 'The saved update retry policy is invalid. Automatic updates are paused; retry manually after reviewing local engine settings.' }; }
  }
  async function pauseRetry(reason: string, cancelled: boolean) {
    if (cancelled && !pointer) return;
    if (!cancelled) failures = Math.min(6, failures + 1);
    const milliseconds = cancelled ? 60 * 60_000 : Math.min(6 * 60 * 60_000, 15 * 60_000 * 2 ** Math.max(0, failures - 1));
    view = { ...view, updateRetryAt: new Date(Date.now() + milliseconds).toISOString(), updateError: reason.slice(0, 800) }; await saveRetry().catch(() => {});
  }
  async function clearRetry() { failures = 0; delete view.updateRetryAt; delete view.updateError; await saveRetry().catch(() => {}); }
  function requireSupported() { if (disposed) throw new Error('The managed engine is shutting down.'); if (!supported) throw new Error('Managed portable Ollama supports Windows x64 and arm64 only.'); }
  function revision(value: unknown): Revision {
    const item = value as Revision;
    if (!item || item.signatureVerified !== true || !versionPattern.test(item.version) || typeof item.id !== 'string' || !new RegExp(`^${item.version.replaceAll('.', '\\.')}-(?:x64|arm64)-[a-f0-9-]{36}$`).test(item.id) || !/^[a-f0-9]{64}$/.test(item.archiveSha256) || !/^[a-f0-9]{64}$/.test(item.executableSha256)) throw new Error('The activation record is invalid.'); return item;
  }
  async function stopServer(server: Server) { await server.process.stop(); allOwned.delete(server); }
  async function prune() {
    const keep = new Set([pointer?.current.id, pointer?.previous?.id, ...[...allOwned].filter(server => server.process.alive()).map(server => server.revisionId)]);
    for (const entry of await readdir(versions, { withFileTypes: true })) if (entry.isDirectory() && revisionIdPattern.test(entry.name) && !keep.has(entry.name)) {
      try { const receiptPath = join(versions, entry.name, 'receipt.json'); if (!(await lstat(receiptPath)).isFile() || (await lstat(receiptPath)).isSymbolicLink()) continue; const receipt = JSON.parse(await readFile(receiptPath, 'utf8')) as Revision & { format?: number }; if (receipt.format !== 1 || revision(receipt).id !== entry.name) continue; }
      catch { continue; }
      await rm(join(versions, entry.name), { recursive: true, force: true });
    }
  }
  async function executable(item: Revision, signal: AbortSignal) {
    const folder = join(versions, item.id), binary = join(folder, 'ollama.exe');
    const binaryInfo = await lstat(binary), location = relative(await realpath(versions), await realpath(binary));
    if ((await lstat(folder)).isSymbolicLink() || !binaryInfo.isFile() || binaryInfo.isSymbolicLink() || isAbsolute(location) || location === '..' || location.startsWith(`..${sep}`)) throw new Error('The engine path is not an owned regular file.');
    if (await hashFile(binary) !== item.executableSha256) throw new Error('The installed engine integrity check failed.');
    if (signal.aborted) throw new EngineFailure('Engine activation was cancelled before execution.');
    return binary;
  }
  async function spawnOwned(binary: string, signal: AbortSignal) {
    const port = await (dependencies.freePort ?? freePort)(); if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 11434) throw new Error('No private loopback port is available.');
    const baseUrl = `http://127.0.0.1:${port}`;
    const controlled = { OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_MODELS: models, OLLAMA_NO_CLOUD: '1', OLLAMA_CONTEXT_LENGTH: '8192', OLLAMA_MAX_LOADED_MODELS: '1', OLLAMA_NUM_PARALLEL: '1' };
    const environment: NodeJS.ProcessEnv = { ...process.env, ...controlled }; delete environment.OLLAMA_ORIGINS;
    const processHandle = dependencies.spawn ? await dependencies.spawn(binary, resolve(binary, '..'), environment) : await new Promise<ManagedOllamaProcess>((done, reject) => {
      const started = new Date().toISOString(), child = spawn(binary, ['serve'], { cwd: resolve(binary, '..'), env: environment, shell: false, windowsHide: true, stdio: 'ignore' }); let alive = true;
      child.once('exit', () => { alive = false; }); child.once('error', () => { alive = false; reject(new Error('The managed engine could not start.')); });
      child.once('spawn', () => done({ pid: child.pid!, alive: () => alive, async stop() { if (!alive) return; await powershell(stopScript, { AMP_OLLAMA_PID: String(child.pid), AMP_OLLAMA_EXE: binary, AMP_OLLAMA_STARTED: started }, undefined, 10_000); } }));
    });
    options.onSpawn?.({ pid: processHandle.pid, executable: binary, baseUrl, modelsDirectory: models, environment: controlled });
    const server = { process: processHandle, baseUrl, revisionId: basename(resolve(binary, '..')) }; allOwned.add(server);
    if (signal.aborted) { await stopServer(server); throw new Error('Engine activation cancelled.'); }
    return server;
  }
  async function health(server: NonNullable<typeof owned>, version: string, signal: AbortSignal) {
    if (dependencies.health) return dependencies.health(server.baseUrl, version, server.process, signal);
    const until = Date.now() + 45_000;
    while (Date.now() < until && !signal.aborted && server.process.alive()) {
      try {
        const response = await fetcher(`${server.baseUrl}/api/version`, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]) });
        if (response.ok) { const value = await response.json() as { version?: string }; if (value.version !== version) throw new Error('Unexpected engine version.'); await powershell(portScript, { AMP_OLLAMA_PID: String(server.process.pid), AMP_OLLAMA_PORT: new URL(server.baseUrl).port }, signal); if (!server.process.alive()) throw new Error('The engine stopped during verification.'); return; }
      } catch { if (!server.process.alive() || signal.aborted) break; }
      await wait(250);
    }
    throw new EngineFailure('The engine did not pass its private owned-listener health check. Check local port restrictions and retry.');
  }
  async function activate(item: Revision, signal: AbortSignal, commit: boolean) {
    while (!await options.isIdle()) { if (signal.aborted || disposed) throw new Error('Activation cancelled.'); set('waiting-idle', 'The verified engine is staged. It will activate when local work is idle.'); await wait(500); }
    activating = true; let candidate: NonNullable<typeof owned> | null = null;
    try {
      if (signal.aborted) throw new Error('Activation cancelled.'); set('starting', 'Starting and verifying the private local engine.');
      candidate = await spawnOwned(await executable(item, signal), signal); await health(candidate, item.version, signal);
      if (!await options.isIdle() || signal.aborted) throw new Error('Local work started before activation could finish.');
      if (commit) { const next: Pointer = { format: 1, current: item, ...(pointer?.current ? { previous: pointer.current } : {}) }; const temporary = `${pointerFile}.${randomUUID()}.tmp`; await writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' }); await rename(temporary, pointerFile); pointer = next; }
      const previous = owned; owned = candidate; candidate = null;
      view = { ...view, mode: 'managed', installedVersion: item.version }; set('ready', 'The app-managed local engine is ready on its private loopback endpoint.');
      if (previous) { try { await stopServer(previous); } catch { set('ready', 'The verified engine is ready. Cleanup of a previous owned process will be retried when this app closes.'); } }
      await prune().catch(() => {});
    } finally { if (candidate) await stopServer(candidate); activating = false; }
  }
  async function readPointer() {
    try { const value = JSON.parse(await readFile(pointerFile, 'utf8')) as Pointer; if (value.format !== 1) throw new Error('Unknown activation format.'); pointer = { format: 1, current: revision(value.current), ...(value.previous ? { previous: revision(value.previous) } : {}) }; view = { ...view, mode: 'managed', installedVersion: pointer.current.version }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; view = { ...view, mode: 'managed' }; throw new Error('The local engine activation record is invalid.'); }
  }
  async function start() {
    requireSupported(); if (startup) return startup; if (operation) return operation; if (owned?.process.alive()) return;
    startup = (async () => {
      if (!pointer) await readPointer(); if (!pointer) throw new Error('Set up the managed engine explicitly before starting it.');
      const abort = new AbortController(); cancellations.add(abort);
      try { await activate(pointer.current, abort.signal, false); }
      catch { if (pointer.previous && !abort.signal.aborted) { try { await activate(pointer.previous, abort.signal, true); return; } catch { /* Leave both version directories intact. */ } } set('failed', 'The installed engine could not start. Its previous version and model weights were preserved.'); }
      finally { cancellations.delete(abort); }
    })().finally(() => { startup = null; });
    return startup;
  }
  async function externalVersion(signal?: AbortSignal) {
    if (view.mode !== 'external') return;
    try { const response = await fetcher('http://127.0.0.1:11434/api/version', { redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(1_500)]) : AbortSignal.timeout(1_500) }); const value = await response.json() as { version?: string }; if (!response.ok || !value.version || !versionPattern.test(value.version)) throw new Error('External version unavailable.'); view = { ...view, installedVersion: value.version }; if (!operation && !startup && !activating) set('ready', 'Your external Ollama is running. Managed portable setup is optional; this app never updates or stops the external service.'); }
    catch { if (!operation && !startup && !activating) set(view.installedVersion ? 'stopped' : 'not-installed', 'External Ollama is not reachable. Start it yourself, or explicitly set up the managed portable engine on supported Windows systems.'); }
  }
  async function check() {
    if (disposed) throw new Error('The managed engine is shutting down.');
    const abort = new AbortController(); cancellations.add(abort);
    const task = (async () => { try { await externalVersion(abort.signal); if (!supported || abort.signal.aborted) return; latest = await (dependencies.release ?? (() => fetchOfficialOllamaRelease({ arch: options.arch as 'x64' | 'arm64', fetcher, signal: abort.signal })))(); view = { ...view, latestVersion: latest.version, ...(!operation ? { downloadBytes: latest.bytes } : {}), lastCheckedAt: new Date().toISOString() }; }
      catch { if (!abort.signal.aborted) throw new Error('Official engine update metadata could not be verified. Existing local files were preserved.'); }
      finally { cancellations.delete(abort); } })();
    checks.add(task); try { await task; } finally { checks.delete(task); }
  }
  async function install() {
    requireSupported(); if (operation || startup) return;
    const abort = new AbortController(); cancellations.add(abort);
    operation = (async () => {
      let staging = '', archive = '';
      try {
        await mkdir(versions, { recursive: true, mode: 0o700 }); await mkdir(models, { recursive: true, mode: 0o700 });
        if (!latest) { latest = await (dependencies.release ?? (() => fetchOfficialOllamaRelease({ arch: options.arch as 'x64' | 'arm64', fetcher, signal: abort.signal })))(); view = { ...view, latestVersion: latest.version, lastCheckedAt: new Date().toISOString() }; } const release = latest; if (!release || abort.signal.aborted) throw new Error('Setup cancelled.');
        if (pointer && compareOllamaVersions(release.version, pointer.current.version) <= 0) { set(owned?.process.alive() ? 'ready' : 'stopped', 'The installed managed engine is current.'); return; }
        if (release.bytes > 8 * GiB || await available() < release.bytes + headroom) throw new EngineFailure('Not enough free space for the engine archive. Free disk space and retry setup.');
        const id = `${release.version}-${options.arch}-${randomUUID()}`; staging = join(versions, id); archive = join(options.directory, `${id}.zip`); await mkdir(staging, { mode: 0o700 });
        view = { ...view, downloadBytes: release.bytes, completedBytes: 0 }; set('downloading', 'Downloading the official portable engine. Existing workers can continue until activation.');
        const response = await fetchOfficialOllamaAsset(release.url, { fetcher, signal: abort.signal }); if (!response.body) throw new Error('The portable archive body is missing.');
        const reader = response.body.getReader(), file = await open(archive, 'wx', 0o600), hash = createHash('sha256'); let received = 0;
        try { while (true) { const part = await reader.read(); if (part.done) break; received += part.value.byteLength; if (received > release.bytes) throw new Error('The portable archive exceeds its official size.'); hash.update(part.value); await file.writeFile(part.value); view = { ...view, completedBytes: received }; } await file.sync(); }
        finally { await reader.cancel().catch(() => {}); reader.releaseLock(); await file.close(); }
        set('verifying', 'Verifying the official archive checksum and safe extraction paths.');
        if (received !== release.bytes || hash.digest('hex') !== release.sha256) throw new EngineFailure('The official engine checksum or size did not match. Retry the download; no unverified executable was started.');
        const inventory = await inspectOllamaZip(archive); if (await available() < inventory.expandedBytes + headroom) throw new EngineFailure('Not enough free space for the expanded engine. Free disk space and retry setup.');
        set('installing', 'Extracting the verified portable engine without a global installer.');
        await (dependencies.extract ?? ((zip, destination, signal) => powershell(extractScript, { AMP_OLLAMA_ZIP: zip, AMP_OLLAMA_DEST: destination }, signal, 10 * 60_000)))(archive, staging, abort.signal);
        const binary = join(staging, 'ollama.exe'); if (!(await lstat(binary)).isFile() || (await lstat(binary)).isSymbolicLink()) throw new Error('The portable executable is missing or linked.');
        const executableSha256 = await hashFile(binary);
        if (dependencies.verifyExecutable) {
          try { await dependencies.verifyExecutable(binary, abort.signal); }
          catch { throw new EngineFailure('The Ollama executable signature could not be validated. Check Windows certificate trust and retry; no unsigned executable was started.'); }
        } else {
          const diagnostic = await signatureDiagnostic(binary, abort.signal);
          try { options.onSignatureVerification?.({ ...diagnostic }); } catch { /* A QA observer cannot authorize an invalid executable. */ }
          if (!diagnostic.verified) throw new EngineFailure(`The Ollama executable signature was rejected (${diagnostic.status}${diagnostic.status === 'Valid' ? '; publisher did not match Ollama Inc.' : ''}). No unverified executable was started.`);
        }
        if (await hashFile(binary) !== executableSha256) throw new EngineFailure('The portable executable changed during verification. Retry setup.');
        const item: Revision = { id, version: release.version, archiveSha256: release.sha256, executableSha256, signatureVerified: true };
        await writeFile(join(staging, 'receipt.json'), JSON.stringify({ format: 1, ...item }), { mode: 0o600, flag: 'wx' });
        await activate(item, abort.signal, true); staging = ''; await clearRetry();
      } catch (error) { const reason = error instanceof EngineFailure ? error.message : view.status === 'downloading' ? 'The official engine download failed. Check your internet connection and disk space, then retry.' : view.status === 'installing' ? 'Portable ZIP extraction failed its Windows safety checks. Check disk space and PowerShell availability, then retry.' : 'Portable engine setup failed verification or activation.'; const message = abort.signal.aborted ? pointer ? 'Setup cancelled. Installed versions and model weights were preserved. Automatic managed updates are paused for one hour; manual retry is available. Disable automatic runtime updates to pause the policy.' : 'Setup cancelled. No automatic initial setup will start. Existing models and external Ollama were preserved.' : `${reason} Existing versions and all model weights were preserved.`; set(owned?.process.alive() ? 'ready' : pointer ? 'stopped' : 'failed', message); await pauseRetry(message, abort.signal.aborted); }
      finally { if (archive) await rm(archive, { force: true }).catch(() => {}); if (staging && ![pointer?.current.id, pointer?.previous?.id, ...[...allOwned].map(server => server.revisionId)].some(id => id && join(versions, id) === staging)) await rm(staging, { recursive: true, force: true }).catch(() => {}); cancellations.delete(abort); operation = null; }
    })();
  }
  return {
    status: () => { if (view.status === 'ready' && owned && !owned.process.alive()) set('failed', 'The owned local engine stopped unexpectedly. Its installed versions and weights were preserved.'); return { ...view }; }, baseUrl: () => owned?.process.alive() ? owned.baseUrl : undefined, applying: () => activating,
    async initialize() { if (disposed) return; await mkdir(options.directory, { recursive: true, mode: 0o700 }); if (!supported) { await externalVersion(); return; } await loadRetry(); try { if (!pointer) await readPointer(); if (pointer) await start(); else await externalVersion(); } catch { set('failed', 'The saved managed engine could not be verified. Existing versions and weights were preserved.'); } },
    check, install, start,
    async cancel() { for (const abort of cancellations) abort.abort(); await Promise.allSettled([operation, startup, ...checks]); },
    async dispose() { if (disposed) return; disposed = true; for (const abort of cancellations) abort.abort(); await Promise.allSettled([operation, startup, ...checks]); owned = null; const stopped = await Promise.allSettled([...allOwned].map(stopServer)); set(pointer ? 'stopped' : 'not-installed', 'The owned local engine stopped. Versions and model weights were preserved.'); if (stopped.some(result => result.status === 'rejected')) throw new Error('One owned process could not be stopped safely.'); },
  };
}
