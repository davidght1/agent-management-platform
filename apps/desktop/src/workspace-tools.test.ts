import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceTools, workspaceToolDefinitions, type WorkspaceToolsOptions } from './workspace-tools.js';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function setup(extra: Partial<WorkspaceToolsOptions> = {}) {
  const base = mkdtempSync(join(tmpdir(), 'office-workspace-tools-')); directories.push(base);
  const directory = join(base, 'workspace'); mkdirSync(directory);
  const controller = new AbortController(), authorize = vi.fn(async () => true);
  const tools = createWorkspaceTools({ directory, signal: controller.signal, authorize, ...extra });
  return { base, directory, controller, authorize, tools };
}
const html = (script = 'document.body.dataset.checked = "true";') => `<!doctype html><html><head><title>Fixture app</title></head><body><button id="go">Go</button><script>${script}</script></body></html>`;

describe('bounded approved workspace file capabilities (real disposable files, no model inference)', () => {
  it('exposes only the four reviewed function schemas and no shell/eval operation', () => {
    expect(workspaceToolDefinitions.map(tool => tool.function.name)).toEqual(['list_files', 'read_file', 'write_file', 'check_html']);
    expect(workspaceToolDefinitions.every(tool => tool.type === 'function' && tool.function.parameters.additionalProperties === false)).toBe(true);
  });

  it('advertises only path and content for writes while the executor owns source-version capture', () => {
    const write = workspaceToolDefinitions.find(tool => tool.function.name === 'write_file')!;
    expect(Object.keys(write.function.parameters.properties)).toEqual(['path', 'content']);
    expect(write.function.parameters.required).toEqual(['path', 'content']);
    expect(write.function.parameters.properties).not.toHaveProperty('expectedSha256');
  });

  it('creates complete100KiB files only after displaying exact full content and hashes', async () => {
    const fixture = setup(), content = 'a'.repeat(100 * 1024);
    const result = await fixture.tools.execute('write_file', { path: 'app.html', content, expectedSha256: null });
    expect(result).toMatchObject({ ok: true, data: { path: 'app.html', bytes: content.length, sha256: hash(content), previousSha256: null }, evidence: { kind: 'file-write', status: 'recorded', sourceSha256: hash(content) } });
    expect(readFileSync(join(fixture.directory, 'app.html'), 'utf8')).toBe(content);
    const approved = fixture.authorize.mock.calls[0]![0] as { description: string; paths: string[] };
    expect(approved.description.endsWith(content)).toBe(true); expect(approved.description).toContain(hash(content)); expect(approved.paths).toEqual([join(fixture.directory, 'app.html')]);
    expect(readdirSync(fixture.directory)).toEqual(['app.html']);
  });

  it('rejects over-budgetUTF8 writes and invalidUnicode without permission or partial files', async () => {
    const fixture = setup();
    for (const content of ['a'.repeat(100 * 1024 + 1), 'א'.repeat(60_000), 'contains\0binary', '\ud800']) expect(await fixture.tools.execute('write_file', { path: 'app.txt', content })).toMatchObject({ ok: false, error: { code: 'invalid_content' } });
    expect(fixture.authorize).not.toHaveBeenCalled(); expect(readdirSync(fixture.directory)).toEqual([]);
  });

  it.each(['../escape.txt', '/tmp/escape.txt', 'C:/escape.txt', 'C:\\escape.txt', '\\\\server\\share.txt', 'a/../escape.txt', 'a//escape.txt', './app.txt', '.env', '.git/config', 'api-tokens.json', 'credentials.json', 'CON.txt', 'aux', 'COM1.log', 'a.txt:alternate', 'trailing.', 'trailing ', 'a\n.txt', 'a'.repeat(81)])('rejects unsafe path%s before asking permission', async path => {
    const fixture = setup(); expect(await fixture.tools.execute('write_file', { path, content: 'unreachable' })).toMatchObject({ ok: false, error: { code: 'invalid_path' } }); expect(fixture.authorize).not.toHaveBeenCalled(); expect(readdirSync(fixture.directory)).toEqual([]);
  });

  it('never follows a directory symlink/junction or reads/writes a hardlink', async () => {
    const fixture = setup(), outside = join(fixture.base, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'secret.txt'), 'private outside file');
    symlinkSync(outside, join(fixture.directory, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    linkSync(join(outside, 'secret.txt'), join(fixture.directory, 'hardlinked.txt'));
    for (const path of ['linked/secret.txt', 'hardlinked.txt']) {
      expect((await fixture.tools.execute('read_file', { path })).ok).toBe(false);
      expect((await fixture.tools.execute('write_file', { path, content: 'must not overwrite' })).ok).toBe(false);
    }
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('private outside file'); expect(fixture.authorize).not.toHaveBeenCalled();
  });

  it('lists at most100 safe entries and explicitly reports omitted names', async () => {
    const fixture = setup(); for (let index = 0; index < 110; index++) writeFileSync(join(fixture.directory, `file-${index}.txt`), 'x'); writeFileSync(join(fixture.directory, '.env'), 'secret');
    const result = await fixture.tools.execute('list_files', {});
    expect(result).toMatchObject({ ok: true, data: { truncated: true }, evidence: { kind: 'file-list', status: 'recorded' } });
    expect(result.data!.entries).toHaveLength(100); expect(JSON.stringify(result.data)).not.toContain('.env'); expect(JSON.stringify(result.data)).not.toContain('secret');
  });

  it('reads authorizedUTF8 with a bounded prefix, explicit truncation and full source hash', async () => {
    const fixture = setup(), content = 'א'.repeat(15_001); writeFileSync(join(fixture.directory, 'notes.txt'), content);
    const result = await fixture.tools.execute('read_file', { path: 'notes.txt' });
    expect(result).toMatchObject({ ok: true, data: { truncated: true, bytes: 30_002, sha256: hash(content), content: 'א'.repeat(15_000) }, evidence: { sourceSha256: hash(content) } });
    expect(fixture.authorize).toHaveBeenCalledTimes(1);
  });

  it('does not disclose a file changed after the owner approved a different read snapshot', async () => {
    let directory = '';
    const fixture = setup({ authorize: async () => { writeFileSync(join(directory, 'notes.txt'), 'changed private content'); return true; } }); directory = fixture.directory;
    writeFileSync(join(directory, 'notes.txt'), 'reviewed original');
    const result = await fixture.tools.execute('read_file', { path: 'notes.txt' });
    expect(result).toMatchObject({ ok: false, error: { code: 'file_conflict' } }); expect(JSON.stringify(result)).not.toContain('changed private content');
  });

  it('preservesUTF8BOM in exact source evidence', async () => {
    const fixture = setup(), content = '\ufeff' + html(); writeFileSync(join(fixture.directory, 'app.html'), content);
    const result = await fixture.tools.execute('check_html', { path: 'app.html' });
    expect(result.ok).toBe(true); expect(result.artifact?.content).toBe(content); expect(result.artifact?.sha256).toBe(hash(result.artifact!.content));
  });

  it('preserves well-formedUTF8BOM on approved writes rather than normalizing the source', async () => {
    const fixture = setup(), content = '\ufeff' + html();
    expect(await fixture.tools.execute('write_file', { path: 'app.html', content })).toMatchObject({ ok: true, data: { sha256: hash(content) } });
    expect(readFileSync(join(fixture.directory, 'app.html'), 'utf8')).toBe(content);
  });

  it('rejects oversized, malformedUTF8 and binary reads before permission', async () => {
    const fixture = setup();
    for (const [name, content] of [['large.txt', Buffer.alloc(250 * 1024 + 1, 97)], ['bad.txt', Buffer.from([0xff])], ['binary.txt', Buffer.from([97, 0, 98])]] as const) {
      writeFileSync(join(fixture.directory, name), content); expect((await fixture.tools.execute('read_file', { path: name })).ok).toBe(false);
    }
    expect(fixture.authorize).not.toHaveBeenCalled();
  });

  it('honors creation/expected-version semantics and preserves the winning version after stale approval', async () => {
    let directory = '';
    const fixture = setup({ authorize: async () => { writeFileSync(join(directory, 'file.txt'), 'concurrent winning value'); return true; } }); directory = fixture.directory;
    writeFileSync(join(directory, 'file.txt'), 'original');
    expect(await fixture.tools.execute('write_file', { path: 'file.txt', content: 'new', expectedSha256: null })).toMatchObject({ error: { code: 'file_conflict' } });
    expect(await fixture.tools.execute('write_file', { path: 'file.txt', content: 'new', expectedSha256: hash('wrong') })).toMatchObject({ error: { code: 'file_conflict' } });
    expect(await fixture.tools.execute('write_file', { path: 'file.txt', content: 'new', expectedSha256: hash('original') })).toMatchObject({ ok: false, error: { code: 'file_conflict' } });
    expect(readFileSync(join(directory, 'file.txt'), 'utf8')).toBe('concurrent winning value'); expect(readdirSync(directory)).toEqual(['file.txt']);
  });

  it('still rejects malformed optional trusted-caller hashes rather than normalizing them', async () => {
    const fixture = setup(); writeFileSync(join(fixture.directory, 'file.txt'), 'original');
    for (const expectedSha256 of ['current_hash', '<SHA256>', '', 'g'.repeat(64), 123]) expect(await fixture.tools.execute('write_file', { path: 'file.txt', content: 'replacement', expectedSha256 })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    expect(fixture.authorize).not.toHaveBeenCalled(); expect(readFileSync(join(fixture.directory, 'file.txt'), 'utf8')).toBe('original');
  });

  it('denied mutations have no effect and do not create parents', async () => {
    const fixture = setup({ authorize: async () => false });
    expect(await fixture.tools.execute('write_file', { path: 'app.txt', content: 'not authorized' })).toMatchObject({ ok: false, error: { code: 'permission_denied' }, evidence: { status: 'denied' } });
    expect((await fixture.tools.execute('write_file', { path: 'missing/app.txt', content: 'no implicit mkdir' })).ok).toBe(false); expect(readdirSync(fixture.directory)).toEqual([]);
  });

  it('cancels an unresolved permission without writing or hanging', async () => {
    let asked = false;
    const fixture = setup({ authorize: () => { asked = true; return new Promise(() => {}); } });
    const request = fixture.tools.execute('write_file', { path: 'app.txt', content: 'not written' }); await vi.waitFor(() => expect(asked).toBe(true)); fixture.controller.abort();
    expect(await request).toMatchObject({ ok: false, error: { code: 'cancelled' } }); expect(existsSync(join(fixture.directory, 'app.txt'))).toBe(false);
  });

  it('detects a replaced parent directory while permission is pending', async () => {
    let directory = '';
    const fixture = setup({ authorize: async () => { renameSync(join(directory, 'nested'), join(directory, 'previous')); mkdirSync(join(directory, 'nested')); return true; } }); directory = fixture.directory; mkdirSync(join(directory, 'nested'));
    expect(await fixture.tools.execute('write_file', { path: 'nested/app.txt', content: 'stale scope' })).toMatchObject({ ok: false, error: { code: 'workspace_changed' } }); expect(readdirSync(join(directory, 'nested'))).toEqual([]);
  });

  it('detects a replaced root and safely redacts underlying exceptions', async () => {
    const fixture = setup(); renameSync(fixture.directory, fixture.directory + '-old'); mkdirSync(fixture.directory);
    expect(await fixture.tools.execute('list_files', {})).toMatchObject({ ok: false, error: { code: 'workspace_changed' } });
    const failing = setup({ authorize: async () => { throw new Error('TOKEN=do-not-leak'); } });
    expect(JSON.stringify(await failing.tools.execute('write_file', { path: 'app.txt', content: 'source' }))).not.toContain('do-not-leak');
  });

  it('bounds all tool calls including unknown operations and rejects extra arguments', async () => {
    const fixture = setup();
    expect(await fixture.tools.execute('shell', { command: 'anything' })).toMatchObject({ error: { code: 'unknown_tool' } });
    expect(await fixture.tools.execute('write_file', { path: 'app.txt', content: 'no', command: 'anything' })).toMatchObject({ error: { code: 'invalid_arguments' } });
    for (let index = 0; index < 38; index++) await fixture.tools.execute('unknown', {});
    expect(await fixture.tools.execute('list_files', {})).toMatchObject({ ok: false, error: { code: 'tool_budget_exhausted' } }); expect(fixture.authorize).not.toHaveBeenCalled();
  });

  it('rejects relative or linked workspace roots', () => {
    const fixture = setup(); expect(() => createWorkspaceTools({ directory: 'relative', signal: fixture.controller.signal, authorize: async () => true })).toThrow('absolute');
    const link = join(fixture.base, 'linked'); symlinkSync(fixture.directory, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => createWorkspaceTools({ directory: link, signal: fixture.controller.signal, authorize: async () => true })).toThrow('real private directory');
  });
});

describe('exact-source static and declarative browser workspace checks', () => {
  it('provides a complete model-facing check_html example accepted by the strict executor', async () => {
    const definition = workspaceToolDefinitions.find(tool => tool.function.name === 'check_html')!;
    expect(definition.function.parameters.required).toEqual(['path']);
    const example = definition.function.description.match(/Example arguments: (\{.+\})\. Use selectors/);
    expect(example).not.toBeNull();
    const args = JSON.parse(example![1]!);
    const browserCheck = vi.fn(async () => ({ passed: true, checks: [{ name: 'Explicit controlled browser callback; schema-shape fixture only', passed: true }] }));
    const fixture = setup({ browserCheck }); writeFileSync(join(fixture.directory, 'index.html'), html());
    expect(await fixture.tools.execute('check_html', args)).toMatchObject({ ok: true, evidence: { browserSteps: args.checks } });
    expect(browserCheck).toHaveBeenCalledWith({ html: html(), checks: args.checks, signal: fixture.controller.signal });
    expect(args.checks[0]).toMatchObject({ action: 'fill', value: 'Example' });
    expect(args.checks[0]).not.toHaveProperty('text');
  });

  it('requires an explicit path and value field, then accepts only the explicitly corrected call', async () => {
    const browserCheck = vi.fn(async () => ({ passed: true, checks: [{ name: 'Controlled declared callback', passed: true }] }));
    const fixture = setup({ browserCheck }); writeFileSync(join(fixture.directory, 'index.html'), html());
    const wrong = [{ action: 'fill', selector: '#go', text: 'PRIVATE_MODEL_ARGUMENT_DO_NOT_ECHO' }];
    const noPath = await fixture.tools.execute('check_html', { checks: wrong });
    expect(noPath).toMatchObject({ ok: false, error: { code: 'invalid_path', message: expect.stringContaining('"path" argument is required') } });
    expect(noPath.artifact).toBeUndefined();
    const wrongField = await fixture.tools.execute('check_html', { path: 'index.html', checks: wrong });
    expect(wrongField).toMatchObject({ ok: false, error: { code: 'invalid_checks', message: expect.stringContaining('checks[0].value') } });
    expect(JSON.stringify(wrongField)).not.toContain('PRIVATE_MODEL_ARGUMENT_DO_NOT_ECHO');
    expect(fixture.authorize).not.toHaveBeenCalled(); expect(browserCheck).not.toHaveBeenCalled();
    const corrected = [{ action: 'fill', selector: '#go', value: '' }, { action: 'assert_value', selector: '#go', value: '' }];
    expect(await fixture.tools.execute('check_html', { path: 'index.html', checks: corrected })).toMatchObject({ ok: true, evidence: { browserSteps: corrected } });
    expect(fixture.authorize).toHaveBeenCalledTimes(1); expect(browserCheck).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(fixture.directory, 'index.html'), 'utf8')).toBe(html());
  });

  it.each([
    { args: { path: 42 }, field: '"path"', code: 'invalid_path' },
    { args: { path: 'index.html', checks: 'PRIVATE_INPUT' }, field: '"checks"', code: 'invalid_checks' },
    { args: { path: 'index.html', checks: [{ action: 42, selector: '#go' }] }, field: 'checks[0].action', code: 'invalid_checks' },
    { args: { path: 'index.html', checks: [{ action: 'fill', selector: 42, value: 'PRIVATE_INPUT' }] }, field: 'checks[0].selector', code: 'invalid_checks' },
    { args: { path: 'index.html', checks: [{ action: 'fill', selector: '#go', value: 42 }] }, field: 'checks[0].value', code: 'invalid_checks' },
    { args: { path: 'index.html', checks: [{ action: 'assert_text', selector: '#go', value: 'PRIVATE_INPUT' }] }, field: 'checks[0].text', code: 'invalid_checks' },
  ])('returns actionable fixed field names without echoing invalid input: $field', async ({ args, field, code }) => {
    const browserCheck = vi.fn(async () => ({ passed: true, checks: [] }));
    const fixture = setup({ browserCheck }); writeFileSync(join(fixture.directory, 'index.html'), html());
    const result = await fixture.tools.execute('check_html', args);
    expect(result).toMatchObject({ ok: false, error: { code, message: expect.stringContaining(field) } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_INPUT');
    expect(result.artifact).toBeUndefined(); expect(fixture.authorize).not.toHaveBeenCalled(); expect(browserCheck).not.toHaveBeenCalled();
  });

  it('reports an actual duplicate declaration and trusted inline line without leaking private parser content', async () => {
    const browserCheck = vi.fn(async () => ({ passed: true, checks: [{ name: 'Must not execute after compile failure', passed: true }] }));
    const fixture = setup({ browserCheck });
    const source = html('\nconst PRIVATE_DUPLICATE_IDENTIFIER = 1;\nconst PRIVATE_DUPLICATE_IDENTIFIER = 2;\n//# sourceURL=/PRIVATE_SOURCE_PATH/source.js');
    writeFileSync(join(fixture.directory, 'app.html'), source);
    const result = await fixture.tools.execute('check_html', { path: 'app.html', checks: [{ action: 'assert_visible', selector: '#go' }] });
    expect(result).toMatchObject({ ok: false, data: { passed: false, browserSkipped: true }, evidence: { kind: 'html-static', status: 'failed' }, artifact: { content: source, sha256: hash(source) } });
    const syntax = result.evidence!.checks!.find(check => check.name === 'Inline classic script 1 syntax')!;
    expect(syntax).toMatchObject({ passed: false, message: expect.stringContaining('Duplicate declaration in inline script 1 at line 3.') });
    expect(syntax.message).toContain('This syntax-only check does not execute scripts.');
    const diagnostics = JSON.stringify({ checks: result.evidence!.checks, summary: result.evidence!.summary });
    for (const excluded of ['PRIVATE_DUPLICATE_IDENTIFIER', 'PRIVATE_SOURCE_PATH', 'const ', 'SyntaxError:', 'node:vm', 'workspace-inline-1.js', fixture.directory]) expect(diagnostics).not.toContain(excluded);
    expect(browserCheck).not.toHaveBeenCalled(); expect(result.evidence!.browserSteps).toBeUndefined();
  });

  it.each([
    { script: '\nfunction PRIVATE_FUNCTION_NAME() {\n', reason: 'Unexpected end of input', line: 3, privateMarker: 'PRIVATE_FUNCTION_NAME' },
    { script: '\nconst PRIVATE_VARIABLE_NAME = ;', reason: 'Unexpected token', line: 2, privateMarker: 'PRIVATE_VARIABLE_NAME' },
    { script: '\nconst PRIVATE_VALUE = PRIVATE_LEFT PRIVATE_RIGHT;', reason: 'Unexpected identifier', line: 2, privateMarker: 'PRIVATE_' },
    { script: '\nconst value = "PRIVATE_LITERAL_/PRIVATE_PATH', reason: 'Invalid or unexpected token', line: 2, privateMarker: 'PRIVATE_LITERAL_' },
    { script: '\nconst value = /PRIVATE_REGEX(/;', reason: 'Invalid regular expression', line: 2, privateMarker: 'PRIVATE_REGEX' },
    { script: '\nconst PRIVATE_CONSTANT;', reason: 'Missing declaration initializer', line: 2, privateMarker: 'PRIVATE_CONSTANT' },
  ])('categorizes actual parser failures without returning engine text: $reason', async ({ script, reason, line, privateMarker }) => {
    const fixture = setup(); writeFileSync(join(fixture.directory, 'app.html'), html(script));
    const result = await fixture.tools.execute('check_html', { path: 'app.html' });
    const syntax = result.evidence!.checks!.find(check => check.name === 'Inline classic script 1 syntax')!;
    expect(syntax).toMatchObject({ passed: false, message: expect.stringContaining(`${reason} in inline script 1 at line ${line}.`) });
    const diagnostics = JSON.stringify({ checks: result.evidence!.checks, summary: result.evidence!.summary });
    for (const excluded of [privateMarker, '/PRIVATE_PATH', 'SyntaxError:', 'node:vm', 'workspace-inline-1.js', fixture.directory]) expect(diagnostics).not.toContain(excluded);
    expect(result).toMatchObject({ ok: false, data: { scope: 'static-only', passed: false }, evidence: { status: 'failed' } });
  });

  it('keeps inline-script numbering and body-relative locations while executing neither valid nor invalid source', async () => {
    const fixture = setup(), marker = join(fixture.base, 'must-not-exist-on-diagnostic');
    const valid = `require('node:fs').writeFileSync(${JSON.stringify(marker)},'never execute');`;
    const source = html(valid).replace('</body>', '<script>\nlet PRIVATE_SECOND_SCRIPT = 1;\nlet PRIVATE_SECOND_SCRIPT = 2;\n</script></body>');
    writeFileSync(join(fixture.directory, 'app.html'), source);
    const result = await fixture.tools.execute('check_html', { path: 'app.html' });
    expect(existsSync(marker)).toBe(false);
    expect(result.evidence!.checks).toContainEqual({ name: 'Inline classic script 1 syntax', passed: true, message: 'This syntax-only check does not execute scripts. Actual declared browser interactions and assertions are reported separately.' });
    expect(result.evidence!.checks).toContainEqual(expect.objectContaining({ name: 'Inline classic script 2 syntax', passed: false, message: expect.stringContaining('Duplicate declaration in inline script 2 at line 3.') }));
    expect(JSON.stringify(result.evidence!.checks)).not.toContain('PRIVATE_SECOND_SCRIPT');
    expect(JSON.stringify(result.evidence!.checks)).not.toContain(marker);
  });

  it('compiles classic scripts without executing even Node-capable source', async () => {
    const fixture = setup(), marker = join(fixture.base, 'must-not-exist');
    const source = html(`require('node:fs').writeFileSync(${JSON.stringify(marker)},'unsafe if executed'); while(true){break;}`); writeFileSync(join(fixture.directory, 'app.html'), source);
    const result = await fixture.tools.execute('check_html', { path: 'app.html' });
    expect(result).toMatchObject({ ok: true, data: { scope: 'static-only', passed: true }, evidence: { kind: 'html-static', status: 'passed', sourceSha256: hash(source) }, artifact: { path: 'app.html', content: source, sha256: hash(source) } });
    expect(existsSync(marker)).toBe(false); expect(result.evidence!.summary).toContain('Overall product acceptance remains with the owner');
  });

  it.each([
    ['broken syntax', html('const = ;')],
    ['partial document', '<!doctype html><html><body>Partial'],
    ['multiple documents', html() + html()],
    ['external script', html().replace('<script>', '<script src="https://untrusted.example/a.js">')],
    ['external stylesheet', html().replace('</head>', '<link rel="stylesheet" href="theme.css"></head>')],
    ['iframe', html().replace('</body>', '<iframe src="about:blank"></iframe></body>')],
    ['module syntax unsupported', html().replace('<script>', '<script type="module">')],
    ['fenced source', '```html\n' + html() + '\n```'],
  ])('returns failed exact-source evidence for%s and skips browser execution', async (_name, source) => {
    const browserCheck = vi.fn(async () => ({ passed: true, checks: [{ name: 'must not run', passed: true }] }));
    const fixture = setup({ browserCheck }); writeFileSync(join(fixture.directory, 'app.html'), source);
    const result = await fixture.tools.execute('check_html', { path: 'app.html', checks: [{ action: 'assert_visible', selector: 'body' }] });
    expect(result).toMatchObject({ ok: false, data: { passed: false, browserSkipped: true }, evidence: { status: 'failed', sourceSha256: hash(source) }, artifact: { content: source, sha256: hash(source) } }); expect(browserCheck).not.toHaveBeenCalled();
  });

  it('uses only exact approved declarative steps and source for a connected browser checker', async () => {
    const steps = [{ action: 'fill' as const, selector: '#task', value: 'Owner task' }, { action: 'click' as const, selector: '#add' }, { action: 'assert_text' as const, selector: '#tasks', text: 'Owner task' }];
    const browserCheck = vi.fn(async () => ({ passed: true, checks: steps.map(step => ({ name: step.action, passed: true })) }));
    const fixture = setup({ browserCheck }); writeFileSync(join(fixture.directory, 'app.html'), html());
    const result = await fixture.tools.execute('check_html', { path: 'app.html', checks: steps });
    expect(result).toMatchObject({ ok: true, data: { scope: 'declared-browser-checks' }, evidence: { kind: 'html-browser', status: 'passed', browserSteps: steps, sourceSha256: hash(html()) } }); expect(browserCheck).toHaveBeenCalledWith({ html: html(), checks: steps, signal: fixture.controller.signal });
    expect((fixture.authorize.mock.calls[0]![0] as { description: string }).description).toContain('Owner task');
  });

  it('never executes a changed source after approval of an earlier snapshot', async () => {
    let directory = '';
    const browserCheck = vi.fn(async () => ({ passed: true, checks: [{ name: 'not executed', passed: true }] }));
    const fixture = setup({ browserCheck, authorize: async () => { writeFileSync(join(directory, 'app.html'), html('changed();')); return true; } }); directory = fixture.directory; writeFileSync(join(directory, 'app.html'), html());
    expect(await fixture.tools.execute('check_html', { path: 'app.html', checks: [{ action: 'assert_visible', selector: 'body' }] })).toMatchObject({ ok: false, error: { code: 'file_conflict' } }); expect(browserCheck).not.toHaveBeenCalled();
  });

  it('retains exact tested artifact but invalidates current-file success after a concurrent browser-time edit', async () => {
    let directory = '';
    const fixture = setup({ browserCheck: async () => { writeFileSync(join(directory, 'app.html'), html('changed();')); return { passed: true, checks: [{ name: 'Original snapshot check', passed: true }] }; } }); directory = fixture.directory; const source = html(); writeFileSync(join(directory, 'app.html'), source);
    const result = await fixture.tools.execute('check_html', { path: 'app.html', checks: [{ action: 'assert_visible', selector: 'body' }] });
    expect(result).toMatchObject({ ok: false, evidence: { status: 'failed', sourceSha256: hash(source) }, artifact: { content: source, sha256: hash(source) } });
    expect(result.evidence!.checks).toContainEqual(expect.objectContaining({ name: 'Workspace source unchanged after verification', passed: false }));
  });

  it('preserves failing browser outcomes without claiming functional success', async () => {
    const fixture = setup({ browserCheck: async () => ({ passed: false, checks: [{ name: 'Task appears after adding', passed: false, message: 'Expected text was absent.' }] }) }); writeFileSync(join(fixture.directory, 'app.html'), html());
    expect(await fixture.tools.execute('check_html', { path: 'app.html', checks: [{ action: 'assert_text', selector: '#tasks', text: 'new' }] })).toMatchObject({ ok: false, evidence: { kind: 'html-browser', status: 'failed' }, artifact: { content: html() } });
  });

  it('does not pretend requested browser verification happened without a verifier', async () => {
    const fixture = setup(); writeFileSync(join(fixture.directory, 'app.html'), html());
    expect(await fixture.tools.execute('check_html', { path: 'app.html', checks: [{ action: 'click', selector: '#go' }] })).toMatchObject({ ok: false, error: { code: 'browser_unavailable' } }); expect(fixture.authorize).not.toHaveBeenCalled();
  });

  it('records the exact browser plan without upgrading visibility-only checks into interactions', async () => {
    const checks = [{ action: 'assert_visible' as const, selector: '#go' }];
    const fixture = setup({ browserCheck: async input => { input.checks.push({ action: 'click', selector: '#go' }); return { passed: true, checks: [{ name: 'Visibility only', passed: true }] }; } }); writeFileSync(join(fixture.directory, 'app.html'), html());
    const result = await fixture.tools.execute('check_html', { path: 'app.html', checks });
    expect(result.evidence!.browserSteps).toEqual(checks); expect(result.evidence!.browserSteps!.some(step => step.action === 'click' || step.action === 'fill')).toBe(false);
  });

  it('never adds a browser plan to static-only or static-failed evidence', async () => {
    const fixture = setup({ browserCheck: async () => ({ passed: true, checks: [{ name: 'Not called', passed: true }] }) }); writeFileSync(join(fixture.directory, 'app.html'), html());
    expect((await fixture.tools.execute('check_html', { path: 'app.html' })).evidence!.browserSteps).toBeUndefined();
    writeFileSync(join(fixture.directory, 'app.html'), 'Incomplete');
    expect((await fixture.tools.execute('check_html', { path: 'app.html', checks: [{ action: 'assert_visible', selector: 'body' }] })).evidence!.browserSteps).toBeUndefined();
  });

  it.each([
    [{ action: 'eval', selector: 'body', code: 'dangerous()' }],
    [{ action: 'click', selector: 'body', value: 'unexpected' }],
    [{ action: 'fill', selector: 'input' }],
    [{ action: 'assert_text', selector: 'body', text: 'a'.repeat(2001) }],
    [{ action: 'assert_text', selector: 'body', text: '' }],
    [{ action: 'assert_text', selector: 'body', text: '   ' }],
    [{ action: 'assert_visible', selector: 'body\n' }],
    Array.from({ length: 21 }, () => ({ action: 'click', selector: 'button' })),
  ])('rejects unsafe or unbounded browser checks%j', async checks => {
    const browserCheck = vi.fn(async () => ({ passed: true, checks: [] }));
    const fixture = setup({ browserCheck }); writeFileSync(join(fixture.directory, 'app.html'), html());
    expect((await fixture.tools.execute('check_html', { path: 'app.html', checks })).ok).toBe(false); expect(browserCheck).not.toHaveBeenCalled(); expect(fixture.authorize).not.toHaveBeenCalled();
  });

  it('requires actual bounded browser evidence rather than an empty success flag', async () => {
    const fixture = setup({ browserCheck: async () => ({ passed: true, checks: [] }) }); writeFileSync(join(fixture.directory, 'app.html'), html());
    expect(await fixture.tools.execute('check_html', { path: 'app.html', checks: [{ action: 'assert_visible', selector: 'body' }] })).toMatchObject({ ok: false, evidence: { status: 'failed' } });
  });
});
