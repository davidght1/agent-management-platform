import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

if (process.platform !== 'win32') throw new Error('This probe requires the native Windows signature host.');
assert.equal(Number(process.versions.node.split('.')[0]), 24, 'Use the repository-supported Node.js 24 runtime.');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = pathToFileURL(join(root, 'apps/desktop/src/')).href;
// Node 24 strips the erasable TS syntax. Resolve the source's emitted-JS import
// names locally so this exact production helper needs no npm installation.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(sourceRoot)) {
      const source = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
      if (source.href.startsWith(sourceRoot) && existsSync(fileURLToPath(source))) return nextResolve(source.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const output = process.env.AMP_DESKTOP_SIGNATURE_PROBE_OUTPUT ? resolve(process.env.AMP_DESKTOP_SIGNATURE_PROBE_OUTPUT) : join(tmpdir(), 'agent-office-signature-probe');
await mkdir(output, { recursive: true });
const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const evidence = { mode: 'native-windows-signature-host-probe', sourceCommit: process.env.GITHUB_SHA ?? null, node: process.versions.node, inheritedEnvironmentPreservedExceptInterpreterModulePath: true, interpreterModulePathSanitized: true, nativeProviderLoginTested: false, modelWeightDownloads: 0 };
try {
  const { signatureDiagnostic, windowsPowerShellEnvironment } = await import(pathToFileURL(join(root, 'apps/desktop/src/managed-ollama.ts')).href);
  assert.equal(typeof signatureDiagnostic, 'function', 'The probe calls the exact exported production signature helper.');
  assert.equal(typeof windowsPowerShellEnvironment, 'function', 'The probe uses the production native interpreter environment.');
  const nativeEnvironment = windowsPowerShellEnvironment(process.env);
  evidence.interpreterModulePath = {
    inherited: Object.entries(process.env).filter(([key]) => key.toLowerCase() === 'psmodulepath').map(([key, value]) => ({ key, value: value.slice(0, 8192) })),
    effective: Object.entries(nativeEnvironment).filter(([key]) => key.toLowerCase() === 'psmodulepath').map(([key, value]) => ({ key, value: value.slice(0, 8192) })),
  };
  console.info(`Native interpreter module path diagnostic: ${JSON.stringify(evidence.interpreterModulePath)}`);
  const diagnostic = await signatureDiagnostic(executable, AbortSignal.timeout(45000));
  evidence.signature = {};
  for (const [key, value] of Object.entries(diagnostic)) {
    if (typeof value === 'string') evidence.signature[key] = value.slice(0, 4096);
    else if (typeof value === 'boolean' || typeof value === 'number') evidence.signature[key] = value;
  }
  console.info(`Production signature helper diagnostic: ${JSON.stringify(evidence.signature)}`);

  const script = `$ErrorActionPreference='Stop'; $command=$null; $commandError=$null; try { $command=Get-Command Get-AuthenticodeSignature -ErrorAction Stop } catch { $commandError=$_.Exception.Message }; @{PSVersion=$PSVersionTable.PSVersion.ToString();PSEdition=$PSVersionTable.PSEdition;PSHome=$PSHOME;PSModulePath=$env:PSModulePath;SignatureCommandAvailable=($null -ne $command);SignatureModuleName=$command.ModuleName;SignatureCommandError=$commandError} | ConvertTo-Json -Compress`;
  try {
    const { stdout } = await promisify(execFile)(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 30000, maxBuffer: 65536, env: nativeEnvironment });
    evidence.host = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
  } catch (error) {
    evidence.host = { error: 'The native host/module diagnostic failed.', stderr: String(error.stderr ?? '').slice(0, 4096), stdout: String(error.stdout ?? '').slice(0, 4096) };
  }
  console.info(`Public PowerShell host diagnostic: ${JSON.stringify(evidence.host)}`);
  assert.equal(diagnostic.status, 'Valid', 'The native helper must successfully inspect the known Windows-signed PowerShell executable.');
  assert.equal(diagnostic.verified, false, 'Microsoft is not accepted as the Ollama publisher.');
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.info(`Signature host probe evidence: ${join(output, 'evidence.json')}`);
}
