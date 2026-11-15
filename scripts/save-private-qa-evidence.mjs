import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repository = 'davidght1/agent-management-platform';
const fail = message => { throw new Error(message); };
const decode = value => { try { return JSON.parse(value); } catch { return fail('GitHub returned invalid QA release metadata.'); } };
export const sameNativePath = (first, second, platform = process.platform) => platform === 'win32' ? first.toLowerCase() === second.toLowerCase() : first === second;
const inside = (root, file) => { const path = relative(root, file); return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path); };
export async function fileDigest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function runGh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', shell: false, windowsHide: true, timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) fail('GitHub could not save private QA evidence. Existing assets were not replaced.');
  return result.stdout;
}
export async function evidenceFiles(environment) {
  const workspace = await realpath(environment.GITHUB_WORKSPACE || fail('GITHUB_WORKSPACE is required.'));
  const temporary = await realpath(environment.RUNNER_TEMP || fail('RUNNER_TEMP is required.'));
  const requested = (environment.AMP_QA_EVIDENCE_PATHS ?? '').split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  if (!requested.length || requested.length > 100) fail('Supply one to 100 exact curated file paths.');
  const files = [], archivePaths = [];
  for (const input of requested) {
    if ([...input].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || '*?[]{}#!'.includes(character))) fail('QA evidence accepts exact file paths only, without globs or controls.');
    const file = resolve(workspace, input), root = [workspace, temporary].filter(candidate => inside(candidate, file)).sort((a, b) => b.length - a.length)[0];
    if (!root) fail('QA evidence must remain inside the workspace or runner temporary directory.');
    const segments = relative(root, file).split(sep);
    if (segments.some(part => /^profile(?:-|$)|^(?:\.git|\.codex|\.claude|\.env(?:\..*)?|models|blobs|auth\.json|credentials(?:\.json)?)$/i.test(part)) || /\.(?:sqlite(?:3)?|db)(?:-|$)/i.test(basename(file))) fail('Profiles, model stores, databases and authentication files are not QA evidence.');
    if (!/\.(?:json|png|exe(?:\.sha256)?)$/i.test(file)) fail('Only curated JSON/PNG evidence or the installer pair may be saved.');
    archivePaths.push(file);
    let cursor = root, absent = false;
    for (const part of segments) {
      cursor = join(cursor, part);
      try { if ((await lstat(cursor)).isSymbolicLink()) fail('QA evidence must not contain symlinks or junctions.'); }
      catch (error) { if (error.code === 'ENOENT') { absent = true; break; } throw error; }
    }
    if (absent) continue;
    const metadata = await lstat(file);
    if (!metadata.isFile() || metadata.isSymbolicLink() || !sameNativePath(await realpath(file), file)) fail('QA evidence paths must identify ordinary files without redirection.');
    if (files.some(item => item.path === file)) fail('Duplicate QA evidence paths are not allowed.');
    files.push({ path: file, bytes: metadata.size });
  }
  if (!files.length && environment.AMP_QA_EVIDENCE_REQUIRED === 'true') fail('Required QA evidence files are missing.');
  return { files, workspace, temporary, archivePaths };
}
export async function savePrivateQaEvidence(environment = process.env, gh = runGh) {
  if (environment.GITHUB_REPOSITORY !== repository) fail('QA evidence must remain in the exact private project repository.');
  if (!/^[a-f0-9]{40}$/i.test(environment.GITHUB_SHA ?? '') || !/^[1-9]\d{0,19}$/.test(environment.GITHUB_RUN_ID ?? '') || !/^[1-9]\d{0,5}$/.test(environment.GITHUB_RUN_ATTEMPT ?? '') || !/^[A-Za-z0-9_-]{1,100}$/.test(environment.GITHUB_JOB ?? '')) fail('A verified Actions run, attempt, job and source commit are required.');
  const name = environment.AMP_QA_EVIDENCE_NAME ?? '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(name)) fail('The QA evidence group name is invalid.');
  const metadata = decode(await gh(['api', `repos/${repository}`]));
  if (metadata.full_name !== repository || metadata.private !== true) fail('QA evidence cannot be saved to a public or different repository.');
  const { files, temporary, archivePaths } = await evidenceFiles(environment);
  if (!files.length) { console.warn(`No optional curated evidence files found for ${name}.`); return { skipped: true, name }; }
  const tag = `qa-windows-${environment.GITHUB_RUN_ID}-${environment.GITHUB_RUN_ATTEMPT}-${environment.GITHUB_JOB}`;
  const pages = decode(await gh(['api', '--paginate', '--slurp', `repos/${repository}/releases?per_page=100`]));
  let release = pages.flat().find(item => item.tag_name === tag);
  const validateRelease = (value, created = false) => {
    if (!value || value.draft !== true || value.tag_name !== tag || value.target_commitish !== environment.GITHUB_SHA) fail(created ? 'The created QA release did not confirm a draft for this exact tag and source commit.' : 'An existing QA release must remain a draft for this exact source commit.');
  };
  const directory = await mkdtemp(join(temporary, 'private-qa-evidence-'));
  try {
    let assets;
    if (environment.AMP_QA_EVIDENCE_DIRECT_FILES === 'true') {
      const installer = files.find(item => /^Agent-Office-Setup-\d+\.\d+\.\d+\.exe$/.test(basename(item.path)));
      if (name !== 'Agent-Office-Windows-x64' || files.length !== 2 || !installer || !files.some(item => item.path === installer.path + '.sha256')) fail('Direct evidence uploads must be the exact installer and adjacent checksum pair.');
      assets = files.map(item => item.path);
    } else {
      if (files.some(item => !/\.(?:json|png)$/i.test(item.path))) fail('Diagnostic archives may contain only curated JSON and PNG files.');
      const archive = join(directory, name + '.zip');
      const python = `import json,os,sys,zipfile\nfrom pathlib import Path\nx=json.load(sys.stdin);files=x['files'];base=os.path.commonpath([os.path.dirname(p) for p in x['paths']])\nwith zipfile.ZipFile(x['archive'],'w',zipfile.ZIP_DEFLATED) as z:\n for f in files:\n  p=Path(f['path']);assert p.is_file() and not p.is_symlink() and p.stat().st_size==f['bytes']\n  relative=os.path.relpath(p,base).replace(os.sep,'/');assert not relative.startswith('../') and not os.path.isabs(relative)\n  z.write(p,relative)\n`;
      const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', python], { input: JSON.stringify({ files, archive, paths: archivePaths }), encoding: 'utf8', shell: false, windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 });
      if (result.status !== 0) fail('The exact curated QA evidence archive could not be created.');
      assets = [archive];
    }
    if (!release) {
      const payload = join(directory, 'release.json');
      await writeFile(payload, JSON.stringify({
        tag_name: tag,
        target_commitish: environment.GITHUB_SHA,
        draft: true,
        name: `UNVERIFIED Windows QA ${environment.GITHUB_RUN_ID} ${environment.GITHUB_JOB}`,
        body: `UNVERIFIED QA diagnostics and build output only. This private draft is NOT an accepted installer release. Product tests may still be running or may have failed.\n\nRun ${environment.GITHUB_RUN_ID}, attempt ${environment.GITHUB_RUN_ATTEMPT}, job ${environment.GITHUB_JOB}. Source: ${environment.GITHUB_SHA}. Only explicitly curated evidence files are included.\n`,
      }));
      // Use the creation response itself: listing can lag a successful write.
      // Never infer success from a later list or relax the draft/source guards.
      release = decode(await gh(['api', '--method', 'POST', `repos/${repository}/releases`, '--input', payload]));
      validateRelease(release, true);
    }
    validateRelease(release);
    const saved = [];
    for (const file of assets) {
      const assetName = basename(file), digest = await fileDigest(file), bytes = (await lstat(file)).size;
      const existing = (release.assets ?? []).find(item => item.name === assetName);
      if (existing) {
        if (existing.size !== bytes || existing.digest !== `sha256:${digest}`) fail('A different evidence asset already exists; QA assets are never overwritten.');
      } else await gh(['release', 'upload', tag, file, '--repo', repository]);
      saved.push({ name: assetName, bytes, sha256: digest });
    }
    console.info(`Saved ${saved.length} curated evidence asset(s) to private draft ${tag}; acceptance is not implied.`);
    return { tag, name, assets: saved, draft: true, accepted: false };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await savePrivateQaEvidence(); }
  catch (error) { console.error(error instanceof Error ? error.message : 'Private QA evidence could not be saved.'); process.exitCode = 1; }
}
