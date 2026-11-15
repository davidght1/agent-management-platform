import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { evidenceFiles, fileDigest, savePrivateQaEvidence, sameNativePath } from './save-private-qa-evidence.mjs';

async function fixture(callback) {
  const root = await mkdtemp(join(tmpdir(), 'private-evidence-test-'));
  const workspace = join(root, 'workspace'), temporary = join(root, 'temporary');
  await mkdir(workspace); await mkdir(temporary);
  const environment = { GITHUB_REPOSITORY: 'davidght1/agent-management-platform', GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', GITHUB_JOB: 'windows-installer', GITHUB_WORKSPACE: workspace, RUNNER_TEMP: temporary, AMP_QA_EVIDENCE_NAME: 'Explicit-QA-fixture', AMP_QA_EVIDENCE_PATHS: join(temporary, 'evidence.json') };
  const state = { calls: [], releases: [], uploads: [], private: true, listReads: 0, staleList: false, creationPayloads: [] };
  const gh = async args => {
    state.calls.push(args);
    if (args[0] === 'api') {
      if (args.includes('--method')) {
        assert.equal(args[args.indexOf('--method') + 1], 'POST');
        assert.ok(args.includes(`repos/${environment.GITHUB_REPOSITORY}/releases`));
        const payload = JSON.parse(await readFile(args[args.indexOf('--input') + 1], 'utf8'));
        state.creationPayloads.push(payload);
        const release = { ...payload, id: 1234, assets: [] };
        state.releases.push(release);
        return JSON.stringify(state.createdResponse ? state.createdResponse(release) : release);
      }
      if (args.includes('--slurp')) { state.listReads++; return JSON.stringify([state.staleList ? [] : state.releases]); }
      return JSON.stringify({ full_name: environment.GITHUB_REPOSITORY, private: state.private });
    }
    if (args[1] === 'upload') {
      const file = args[3], bytes = await readFile(file);
      state.uploads.push({ name: basename(file), bytes });
      state.releases[0].assets.push({ name: basename(file), size: (await stat(file)).size, digest: `sha256:${await fileDigest(file)}` }); return '';
    }
    throw new Error('Unexpected test GitHub operation.');
  };
  const put = async (file = environment.AMP_QA_EVIDENCE_PATHS, content = '{"authoredFixture":true}') => { await mkdir(join(file, '..'), { recursive: true }); await writeFile(file, content); return file; };
  try { await callback({ root, workspace, temporary, environment, gh, state, put }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test('wrong repository is rejected before any GitHub operation', () => fixture(async ({ environment, gh, state }) => {
  await assert.rejects(savePrivateQaEvidence({ ...environment, GITHUB_REPOSITORY: 'someone/public' }, gh), /exact private/); assert.equal(state.calls.length, 0);
}));
test('public repository cannot create a diagnostics release', () => fixture(async ({ environment, gh, state, put }) => {
  await put(); state.private = false; await assert.rejects(savePrivateQaEvidence(environment, gh), /public or different/); assert.equal(state.releases.length, 0);
}));
test('missing optional evidence skips; missing required evidence fails', () => fixture(async ({ environment, gh, state }) => {
  assert.equal((await savePrivateQaEvidence(environment, gh)).skipped, true);
  await assert.rejects(savePrivateQaEvidence({ ...environment, AMP_QA_EVIDENCE_REQUIRED: 'true' }, gh), /Required QA/); assert.equal(state.releases.length, 0);
}));
test('rejects traversal, globs, profiles, authentication files, databases and directories', () => fixture(async ({ environment, temporary, workspace, put }) => {
  const folder = join(temporary, 'directory.json'); await mkdir(folder);
  for (const file of [join(workspace, '..', 'outside.json'), join(temporary, '*.json'), join(temporary, 'profile-secret', 'evidence.json'), join(temporary, '.codex', 'auth.json'), join(temporary, 'office.sqlite'), folder]) {
    if (!file.includes('*') && file !== folder) await put(file);
    await assert.rejects(evidenceFiles({ ...environment, AMP_QA_EVIDENCE_PATHS: file }));
  }
}));
test('rejects a symlink file and symlink parent', { skip: process.platform === 'win32' }, () => fixture(async ({ environment, temporary, put }) => {
  const target = await put(join(temporary, 'real.json'));
  const link = join(temporary, 'linked.json'); await symlink(target, link);
  await assert.rejects(evidenceFiles({ ...environment, AMP_QA_EVIDENCE_PATHS: link }), /symlinks/);
  const directory = join(temporary, 'actual'); await mkdir(directory); await put(join(directory, 'evidence.json'));
  const linkedDirectory = join(temporary, 'linked'); await symlink(directory, linkedDirectory);
  await assert.rejects(evidenceFiles({ ...environment, AMP_QA_EVIDENCE_PATHS: join(linkedDirectory, 'evidence.json') }), /symlinks/);
}));
test('archives exactly curated files with safe relative layout and keeps the release a draft', () => fixture(async ({ environment, temporary, gh, state, put }) => {
  const first = await put(join(temporary, 'qa', 'one', 'evidence.json'));
  const second = await put(join(temporary, 'qa', 'two', 'failure.png'), 'explicit image fixture');
  await put(join(temporary, 'qa', 'profile-secret', 'auth.json'), 'must never be uploaded');
  const result = await savePrivateQaEvidence({ ...environment, AMP_QA_EVIDENCE_PATHS: `${first}\n${second}` }, gh);
  assert.equal(result.accepted, false); assert.equal(result.draft, true); assert.equal(state.uploads.length, 1);
  const listed = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import io,json,sys,zipfile;print(json.dumps(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).namelist()))'], { input: state.uploads[0].bytes, encoding: 'utf8' });
  assert.equal(listed.status, 0); assert.deepEqual(JSON.parse(listed.stdout), ['one/evidence.json', 'two/failure.png']);
  assert.equal(state.creationPayloads.length, 1);
  assert.equal(state.creationPayloads[0].draft, true); assert.equal(state.creationPayloads[0].target_commitish, environment.GITHUB_SHA);
  assert.match(state.creationPayloads[0].body, /UNVERIFIED/);
  assert.equal(state.calls.some(args => args.includes('--clobber') || args.includes('edit') || args.includes('delete')), false);
}));
test('existing published or wrong-source draft releases are rejected', () => fixture(async ({ environment, gh, state, put }) => {
  await put(); const tag = 'qa-windows-123-1-windows-installer';
  for (const existing of [{ tag_name: tag, draft: false, target_commitish: environment.GITHUB_SHA }, { tag_name: tag, draft: true, target_commitish: 'b'.repeat(40) }]) {
    state.releases = [existing]; await assert.rejects(savePrivateQaEvidence(environment, gh), /must remain a draft/);
  }
  assert.equal(state.uploads.length, 0);
}));
test('asset collision fails without overwriting', () => fixture(async ({ environment, gh, state, put }) => {
  await put(); state.releases = [{ tag_name: 'qa-windows-123-1-windows-installer', draft: true, target_commitish: environment.GITHUB_SHA, assets: [{ name: 'Explicit-QA-fixture.zip', size: 1, digest: 'sha256:different' }] }];
  await assert.rejects(savePrivateQaEvidence(environment, gh), /never overwritten/); assert.equal(state.uploads.length, 0);
}));
test('direct installer pair is uploaded separately and repeated equal digests are idempotent', () => fixture(async ({ environment, temporary, gh, state, put }) => {
  const executable = await put(join(temporary, 'Agent-Office-Setup-0.7.1.exe'), 'Authored helper fixture, not a real installer');
  const checksum = await put(executable + '.sha256', 'Authored checksum fixture');
  const direct = { ...environment, AMP_QA_EVIDENCE_NAME: 'Agent-Office-Windows-x64', AMP_QA_EVIDENCE_DIRECT_FILES: 'true', AMP_QA_EVIDENCE_PATHS: `${executable}\n${checksum}` };
  assert.equal((await savePrivateQaEvidence(direct, gh)).assets.length, 2); assert.equal(state.uploads.length, 2);
  assert.equal((await savePrivateQaEvidence(direct, gh)).assets.length, 2); assert.equal(state.uploads.length, 2);
  await assert.rejects(savePrivateQaEvidence({ ...direct, AMP_QA_EVIDENCE_PATHS: executable }, gh), /exact installer/);
}));

test('Windows native path comparison tolerates canonical drive/name casing only', () => {
  assert.equal(sameNativePath('D:\\a\\Fixture.json', 'd:\\a\\fixture.json', 'win32'), true);
  assert.equal(sameNativePath('/tmp/Fixture.json', '/tmp/fixture.json', 'linux'), false);
  assert.equal(sameNativePath('D:\\a\\one.json', 'D:\\a\\two.json', 'win32'), false);
});

test('missing optional files do not flatten a nested failure archive path', () => fixture(async ({ environment, temporary, gh, state, put }) => {
  const absent = join(temporary, 'qa', 'evidence.json');
  const present = await put(join(temporary, 'qa', 'model-download', 'failure.png'), 'Explicit early-failure fixture');
  await savePrivateQaEvidence({ ...environment, AMP_QA_EVIDENCE_PATHS: `${absent}\n${present}` }, gh);
  const listed = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import io,json,sys,zipfile;print(json.dumps(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).namelist()))'], { input: state.uploads[0].bytes, encoding: 'utf8' });
  assert.equal(listed.status, 0); assert.deepEqual(JSON.parse(listed.stdout), ['model-download/failure.png']);
}));

test('first upload uses the structured creation response while release listings remain stale', () => fixture(async ({ environment, gh, state, put }) => {
  await put(); state.staleList = true;
  const result = await savePrivateQaEvidence(environment, gh);
  assert.equal(state.listReads, 1); assert.equal(state.creationPayloads.length, 1);
  assert.equal(state.uploads.length, 1); assert.equal(result.draft, true); assert.equal(result.accepted, false);
  assert.equal(result.tag, state.releases[0].tag_name);
}));
for (const [label, change] of [
  ['published', release => ({ ...release, draft: false })],
  ['wrong source', release => ({ ...release, target_commitish: 'b'.repeat(40) })],
  ['wrong tag', release => ({ ...release, tag_name: 'different-qa-tag' })],
  ['missing result', () => null],
]) test(`rejects ${label} creation response without refetching, uploading or deleting the draft`, () => fixture(async ({ environment, gh, state, put }) => {
  await put(); state.staleList = true; state.createdResponse = change;
  await assert.rejects(savePrivateQaEvidence(environment, gh), /created QA release/);
  assert.equal(state.listReads, 1); assert.equal(state.creationPayloads.length, 1); assert.equal(state.releases.length, 1);
  assert.equal(state.uploads.length, 0); assert.equal(state.calls.some(args => args.includes('delete')), false);
}));
