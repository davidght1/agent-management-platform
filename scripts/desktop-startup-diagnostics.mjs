import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const digest = value => createHash('sha256').update(value).digest('hex');
const failure = error => ({ available: false, errorCode: /^[A-Z0-9_]+$/.test(error?.code ?? '') ? error.code : 'QA_DIAGNOSTIC_UNAVAILABLE' });
async function ordinaryFile(file, maximum = 32 * 1024 * 1024) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maximum) throw Object.assign(Error(), { code: 'QA_UNEXPECTED_FILE' });
    if (resolve(await realpath(file)) !== resolve(file)) throw Object.assign(Error(), { code: 'QA_UNEXPECTED_FILE' });
    return { exists: true, bytes: info.size };
  } catch (error) { if (error.code === 'ENOENT') return { exists: false }; throw error; }
}
function outputReceipt(output) {
  return typeof output === 'string' ? { type: 'string', bytes: Buffer.byteLength(output), sha256: digest(output) } : { type: typeof output };
}

/** Only this harness's newly created profile; never inspect credentials/config. */
export async function inspectDesktopQaProfile({ profile, profileRoot, migrationsDirectory, migrationSource = 'exact-selected-application-resources' }) {
  const base = await realpath(profileRoot), directory = await realpath(profile);
  if (dirname(directory) !== base || !/^profile-[A-Za-z0-9_-]+$/.test(relative(base, directory))) throw Object.assign(Error(), { code: 'QA_PROFILE_NOT_OWNED' });
  const result = { readOnly: true, credentialsOrConfigurationRead: false, promptsOrOutputTextIncluded: false, database: {}, nativeJobs: {} };
  const file = join(directory, 'office.sqlite');
  let snapshotDirectory;
  const originalDigests = {};
  try {
    const metadata = await ordinaryFile(file, 256 * 1024 * 1024);
    result.database = { ...metadata, sidecars: {} };
    for (const suffix of ['-wal', '-shm', '-journal']) result.database.sidecars[suffix] = await ordinaryFile(file + suffix, 256 * 1024 * 1024);
    if (metadata.exists) {
      // Snapshot only the stopped QA database and its existing sidecars. Even a
      // read-only SQLite connection may rebuild a shared-memory read index; do
      // that only on this private copy, never the immediate post-crash original.
      snapshotDirectory = await mkdtemp(join(base, 'private-db-snapshot-'));
      result.database.snapshot = { privateCopy: true, originalFiles: {}, originalsUnchanged: false };
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        const original = file + suffix;
        const info = await ordinaryFile(original, 256 * 1024 * 1024);
        originalDigests[suffix] = info.exists ? digest(await readFile(original)) : null;
        result.database.snapshot.originalFiles[suffix || 'database'] = { ...info, sha256: originalDigests[suffix] };
        if (info.exists) {
          const destination = join(snapshotDirectory, 'office.sqlite' + suffix);
          await copyFile(original, destination);
          if (digest(await readFile(destination)) !== originalDigests[suffix]) throw Object.assign(Error(), { code: 'QA_DATABASE_COPY_CHANGED' });
        }
      }
      const database = new DatabaseSync(join(snapshotDirectory, 'office.sqlite'), { readOnly: true, allowExtension: false });
      try {
        database.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
        const integrity = database.prepare('PRAGMA integrity_check(10)').all();
        result.database.integrity = { ok: integrity.length === 1 && Object.values(integrity[0])[0] === 'ok', resultCount: integrity.length, sha256: digest(JSON.stringify(integrity)) };
        const foreignKeys = database.prepare('PRAGMA foreign_key_check').all();
        result.database.foreignKeys = { ok: foreignKeys.length === 0, violationCount: foreignKeys.length };
        const tables = new Set(database.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
        result.database.schema = {};
        for (const table of ['runs', 'tasks', 'workers', '_desktop_schema_migrations']) {
          result.database.schema[table] = tables.has(table) ? database.prepare(`PRAGMA table_info("${table}")`).all().map(row => ({ name: row.name, type: row.type, notNull: !!row.notnull })) : null;
        }
        const migrations = [];
        for (const name of (await readdir(migrationsDirectory)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()) {
          const source = join(migrationsDirectory, name);
          await ordinaryFile(source, 1024 * 1024);
          migrations.push({ name, sha256: digest(await readFile(source)) });
        }
        const applied = tables.has('_desktop_schema_migrations') ? database.prepare('SELECT name,sha256 FROM _desktop_schema_migrations ORDER BY name LIMIT 128').all() : [];
        const appliedByName = new Map(applied.map(row => [row.name, row.sha256]));
        const sourceByName = new Map(migrations.map(row => [row.name, row.sha256]));
        // Immutable v1 local extension identity, as recorded by the selected app.
        const localExtensionHash = digest(JSON.stringify({ revision: 'desktop_native_runtimes_v1', providerValues: ['openai', 'anthropic', 'gemini', 'ollama'], runtimeValues: ['chat', 'codex', 'claude-managed', 'desktop-codex', 'desktop-claude', 'ollama'] }));
        result.database.migrations = {
          source: migrationSource === 'development-source' ? 'development-source' : 'exact-selected-application-resources',
          sourceCount: migrations.length, appliedCount: applied.length,
          localExtensionV1Matches: appliedByName.get('desktop_native_runtimes_v1') === localExtensionHash,
          sources: migrations.map(row => ({ ...row, applied: appliedByName.has(row.name), matches: appliedByName.get(row.name) === row.sha256 })),
          applied: applied.map(row => ({ name: /^\d{4}_.+\.sql$/.test(row.name) || row.name === 'desktop_native_runtimes_v1' ? row.name : 'unexpected-migration-name', sha256: /^[a-f0-9]{64}$/.test(row.sha256) ? row.sha256 : null, packagedSource: sourceByName.has(row.name), matches: sourceByName.has(row.name) ? sourceByName.get(row.name) === row.sha256 : null })),
          allPackagedSourcesAppliedUnchanged: migrations.length > 0 && migrations.every(row => appliedByName.get(row.name) === row.sha256),
          unknownHostedMigrationCount: applied.filter(row => row.name !== 'desktop_native_runtimes_v1' && !sourceByName.has(row.name)).length,
        };
        if (tables.has('runs')) {
          const runs = database.prepare('SELECT status,runtime,output FROM runs ORDER BY created_at LIMIT 256').all();
          result.database.runs = runs.map((row, index) => ({ index, status: ['starting', 'running', 'completed', 'failed', 'cancelled'].includes(row.status) ? row.status : 'unknown', runtime: ['chat', 'codex', 'claude-managed', 'desktop-codex', 'desktop-claude', 'ollama'].includes(row.runtime) ? row.runtime : 'unknown', output: outputReceipt(row.output) }));
        }
      } finally { database.close(); }
    }
  } catch (error) { result.database.failure = failure(error); }
  finally {
    if (snapshotDirectory) {
      try {
        let unchanged = true;
        for (const suffix of ['', '-wal', '-shm', '-journal']) {
          const info = await ordinaryFile(file + suffix, 256 * 1024 * 1024);
          const current = info.exists ? digest(await readFile(file + suffix)) : null;
          if (current !== originalDigests[suffix]) unchanged = false;
        }
        result.database.snapshot.originalsUnchanged = unchanged;
      } catch (error) { result.database.snapshot.verificationFailure = failure(error); }
      await rm(snapshotDirectory, { recursive: true, force: true });
    }
  }
  try {
    const jobsFile = join(directory, 'runtime', 'jobs.json');
    result.nativeJobs = await ordinaryFile(jobsFile, 8 * 1024 * 1024);
    if (result.nativeJobs.exists) {
      const bytes = await readFile(jobsFile);
      result.nativeJobs.sha256 = digest(bytes);
      let state;
      try { state = JSON.parse(bytes.toString('utf8')); } catch { result.nativeJobs.jsonParseable = false; return result; }
      result.nativeJobs.jsonParseable = true;
      const valid = state?.version === 1 && Array.isArray(state.jobs) && !!state.sessions && typeof state.sessions === 'object' && state.jobs.every(job => typeof job?.id === 'string' && job.id.startsWith('desktop_') && ['codex', 'claude-code', 'ollama'].includes(job.provider));
      result.nativeJobs.productionSchemaValid = valid;
      if (Array.isArray(state?.jobs)) {
        result.nativeJobs.count = state.jobs.length;
        result.nativeJobs.jobs = state.jobs.slice(0, 256).map((job, index) => ({ index, provider: ['codex', 'claude-code', 'ollama'].includes(job?.provider) ? job.provider : 'unknown', status: ['running', 'completed', 'failed', 'cancelled'].includes(job?.status) ? job.status : 'unknown', output: outputReceipt(job?.output), hasError: typeof job?.error === 'string' && !!job.error }));
        result.nativeJobs.truncated = state.jobs.length > 256;
      }
    }
    const temporary = join(directory, 'runtime', 'jobs.json.tmp');
    result.nativeJobs.temporary = await ordinaryFile(temporary, 8 * 1024 * 1024);
    if (result.nativeJobs.temporary.exists) result.nativeJobs.temporary.sha256 = digest(await readFile(temporary));
  } catch (error) { result.nativeJobs.failure = failure(error); }
  return result;
}

// Run in a bounded child so an OS/file/SQLite stall cannot hang the launch test.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { process.stdout.write(JSON.stringify(await inspectDesktopQaProfile(JSON.parse(process.argv[2])))); }
  catch (error) { process.stdout.write(JSON.stringify({ failure: failure(error) })); process.exitCode = 1; }
}

/** No screenshots or arbitrary window text: classify only known own QA windows. */
export const windowsStartupObservationScript = String.raw`
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class AgentOfficeQaStartupWindows {
  private delegate bool Visit(IntPtr window, IntPtr context);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Visit visitor, IntPtr context);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr window, Visit visitor, IntPtr context);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int length);
  public static int[] Inspect(uint process) {
    int windows=0, startupErrors=0, preservedMessages=0, nativeDialogs=0, applicationWindows=0;
    EnumWindows((window, context) => {
      uint owner; GetWindowThreadProcessId(window, out owner); if(owner != process) return true;
      windows++; var title=new StringBuilder(256); GetWindowText(window,title,256);
      var kind=new StringBuilder(64); GetClassName(window,kind,64);
      if(kind.ToString()=="#32770") nativeDialogs++;
      if(title.ToString()=="Agent Office") applicationWindows++;
      if(title.ToString()=="Agent Office could not start") {
        startupErrors++;
        EnumChildWindows(window,(child,unused)=>{var text=new StringBuilder(1024);GetWindowText(child,text,1024);if(text.ToString().Contains("Existing data and credentials have not been replaced.")) preservedMessages++;return true;},IntPtr.Zero);
      }
      return true;
    },IntPtr.Zero);
    return new[]{windows,startupErrors,preservedMessages,nativeDialogs,applicationWindows};
  }
}
'@
$parent=Get-Process -Id ([int]$env:AMP_QA_OBSERVER_PARENT_PID) -ErrorAction Stop
if(![StringComparer]::OrdinalIgnoreCase.Equals($parent.Path,$env:AMP_QA_OBSERVER_PARENT_EXE)) { throw 'The startup observer does not belong to the exact QA harness.' }
$earliest=[DateTime]::Parse($env:AMP_QA_OBSERVER_STARTED).ToUniversalTime()
$deadline=[DateTime]::UtcNow.AddSeconds(100)
$samples=[Collections.Generic.List[object]]::new()
do {
  $all=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath -OperationTimeoutSec 5)
  $byPid=@{};foreach($entry in $all){$byPid[[int]$entry.ProcessId]=$entry}
  $owned=@()
  foreach($entry in $all) {
    if($owned.Count -ge 16) { break }
    if(!$entry.CreationDate -or $entry.CreationDate.ToUniversalTime() -lt $earliest -or ![StringComparer]::OrdinalIgnoreCase.Equals($entry.ExecutablePath,$env:AMP_QA_OBSERVER_EXE)) { continue }
    $cursor=$entry; $descends=$false
    for($depth=0;$depth -lt 32;$depth++) {
      if([int]$cursor.ParentProcessId -eq $parent.Id) { $descends=$true; break }
      $ancestor=$byPid[[int]$cursor.ParentProcessId]
      if(!$ancestor -or $ancestor.CreationDate -gt $cursor.CreationDate) { break };$cursor=$ancestor
    }
    if(!$descends) { continue }
    $processHandle=$null
    try {
      $processHandle=Get-Process -Id ([int]$entry.ProcessId) -ErrorAction Stop; $null=$processHandle.Handle
      if(![StringComparer]::OrdinalIgnoreCase.Equals($processHandle.Path,$env:AMP_QA_OBSERVER_EXE) -or [Math]::Abs(($processHandle.StartTime.ToUniversalTime()-$entry.CreationDate.ToUniversalTime()).TotalMilliseconds) -gt 1) { continue }
      # Hold the verified native process handle while classifying its windows.
      $window=[AgentOfficeQaStartupWindows]::Inspect([uint32]$entry.ProcessId)
      $owned+=@{pid=[int]$entry.ProcessId;parentPid=[int]$entry.ParentProcessId;startedAt=$entry.CreationDate.ToUniversalTime().ToString('o');windowCount=$window[0];knownStartupErrorDialogCount=$window[1];knownDataPreservedMessageCount=$window[2];nativeDialogCount=$window[3];applicationWindowCount=$window[4]}
    } catch { # An already-exited or unverifiable process never grants window authority.
    } finally { if($null -ne $processHandle) { $processHandle.Dispose() } }
  }
  $samples.Add(@{observedAt=[DateTime]::UtcNow.ToString('o');ownedProcesses=$owned})
  if(Test-Path -LiteralPath $env:AMP_QA_OBSERVER_STOP -PathType Leaf) { break }
  Start-Sleep -Seconds 2
} while([DateTime]::UtcNow -lt $deadline -and $samples.Count -lt 52)
@{mode='owned-qa-native-window-observer';noCommandLinesOrWindowText=$true;samples=$samples} | ConvertTo-Json -Depth 7 -Compress
`;
