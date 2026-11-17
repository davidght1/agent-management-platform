import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, opendirSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync, type Stats } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Script } from 'node:vm';
import { extractSingleFileHtml } from '@amp/office-contracts';

export type BrowserCheckStep = { action: 'click' | 'assert_visible'; selector: string } | { action: 'fill' | 'assert_value'; selector: string; value: string } | { action: 'assert_text'; selector: string; text: string };
export interface WorkspaceCheck { name: string; passed: boolean; message?: string; }
export interface BrowserCheckInput { html: string; checks: BrowserCheckStep[]; signal: AbortSignal; }
export interface BrowserCheckResult { passed: boolean; checks: WorkspaceCheck[]; }
export interface WorkspaceToolEvidence {
  id: string;
  tool: string;
  path?: string;
  sourceSha256?: string;
  status: 'passed' | 'failed' | 'recorded' | 'denied';
  kind: 'file-read' | 'file-write' | 'file-list' | 'html-static' | 'html-browser';
  summary: string;
  createdAt: string;
  checks?: WorkspaceCheck[];
  /** Exact declarative plan supplied to the protected browser, never inferred from prose. */
  browserSteps?: BrowserCheckStep[];
}
export interface WorkspaceArtifact { path: string; content: string; sha256: string; }
export interface WorkspaceToolResult {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
  evidence?: WorkspaceToolEvidence;
  artifact?: WorkspaceArtifact;
}
export interface WorkspaceToolsOptions {
  directory: string;
  signal: AbortSignal;
  authorize: (request: { title: string; description: string; paths: string[] }) => Promise<boolean>;
  browserCheck?: (input: BrowserCheckInput) => Promise<BrowserCheckResult>;
}

const pathSchema = { type: 'string', minLength: 1, maxLength: 240, description: 'Portable relative text-file path inside this worker workspace. No hidden/secret files or parent segments.' };
export const workspaceToolDefinitions = [
  { type: 'function', function: { name: 'list_files', description: 'List up to100 safe entries in an existing workspace directory, after one-time owner approval.', parameters: { type: 'object', properties: { path: { type: 'string', maxLength: 240, description: 'Relative directory; omit for the workspace root.' } }, additionalProperties: false } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a UTF-8 workspace text file after one-time owner approval. Returns at most30000 UTF-8 bytes, with an explicit truncation flag and source hash.', parameters: { type: 'object', properties: { path: pathSchema }, required: ['path'], additionalProperties: false } } },
  { type: 'function', function: { name: 'write_file', description: 'Create or replace a UTF-8 text file, at most100KiB. The owner reviews the complete exact proposed content. Existing parent directories only; no shell or code execution.', parameters: { type: 'object', properties: { path: pathSchema, content: { type: 'string', description: 'Complete exact new file content; at most100KiB UTF-8.' } }, required: ['path', 'content'], additionalProperties: false } } },
  { type: 'function', function: { name: 'check_html', description: 'Check a complete standalone HTML file; always provide path. Compile inline classic JavaScript without execution; optional declared browser steps need the protected verifier. fill/assert_value require value, assert_text requires text, click/assert_visible take neither. Example arguments: {"path":"index.html","checks":[{"action":"fill","selector":"#input","value":"Example"},{"action":"click","selector":"#add"},{"action":"assert_text","selector":"#output","text":"Example"}]}. Use selectors from your saved HTML. Passing declared checks is not overall product acceptance.', parameters: { type: 'object', properties: { path: { ...pathSchema, description: 'Required nonempty relative path to the exact saved HTML file, for example index.html. Never omit path.' }, checks: { type: 'array', maxItems: 20, description: 'Optional ordered steps. Every step requires action and selector, plus the field required by that action. No JavaScript/eval steps.', items: { type: 'object', properties: { action: { type: 'string', enum: ['click', 'fill', 'assert_visible', 'assert_text', 'assert_value'], description: 'click/assert_visible: action and selector only. fill/assert_value: also require value. assert_text: also requires nonempty text.' }, selector: { type: 'string', minLength: 1, maxLength: 300, description: 'Required nonempty CSS selector from the saved HTML; at most300 characters and no control characters.' }, text: { type: 'string', minLength: 1, maxLength: 2000, description: 'Required only for assert_text: nonempty expected text. Do not use text for fill or assert_value.' }, value: { type: 'string', maxLength: 2000, description: 'Required for fill and assert_value: exact string value, including an empty string to clear an input. Do not use value for assert_text.' } }, required: ['action', 'selector'], additionalProperties: false } } }, required: ['path'], additionalProperties: false } } },
] as const;

const MAX_FILE_BYTES = 250 * 1024, MAX_WRITE_BYTES = 100 * 1024, MAX_READ_BYTES = 30_000, MAX_CALLS = 40;
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
class ToolFault extends Error { constructor(readonly code: string, message: string) { super(message); } }
function fault(code: string, message: string): never { throw new ToolFault(code, message); }
function sameFile(first: Stats, second: Stats) { return first.dev === second.dev && first.ino === second.ino && first.size === second.size && first.mtimeMs === second.mtimeMs && first.ctimeMs === second.ctimeMs; }
function sameDirectory(first: Stats, second: Stats) { return first.dev === second.dev && first.ino === second.ino; }
function portablePath(value: unknown, directory = false): string {
  if (directory && (value === undefined || value === '')) return '';
  if (typeof value !== 'string' || !value) fault('invalid_path', 'The "path" argument is required and must be a nonempty relative-path string, for example "index.html" for check_html.');
  if (value.length > 240 || value.includes('\\') || isAbsolute(value)) fault('invalid_path', 'Choose a portable relative path within this worker workspace.');
  const parts = value.split('/');
  if (parts.length > 8 || parts.some(part => !/^[A-Za-z0-9][A-Za-z0-9_. -]{0,79}$/.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part) || /(?:^|[_. -])(?:credentials?|secrets?|tokens?|passwords?|auth)(?:[_. -]|$)/i.test(part))) fault('invalid_path', 'Hidden, secret-bearing, device, parent and nonportable paths are excluded from workspace tools.');
  return parts.join('/');
}
function validArguments(value: unknown, keys: string[], label?: string): Record<string, unknown> {
  const args = record(value);
  if (!args || Object.keys(args).some(key => !keys.includes(key))) fault('invalid_arguments', label ? `${label} must be an object with only these supported fields: ${keys.join(', ')}.` : 'This tool received unsupported arguments.');
  return args;
}
function browserSteps(value: unknown): BrowserCheckStep[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) fault('invalid_checks', 'The "checks" argument must be an array of at most20 declarative browser steps.');
  return value.map((raw, index) => {
    const label = `checks[${index}]`, step = validArguments(raw, ['action', 'selector', 'text', 'value'], label);
    if (typeof step.action !== 'string' || !['click', 'fill', 'assert_visible', 'assert_text', 'assert_value'].includes(step.action)) fault('invalid_checks', `${label}.action must be click, fill, assert_visible, assert_text or assert_value.`);
    if (typeof step.selector !== 'string' || !step.selector.trim() || step.selector.length > 300 || [...step.selector].some(character => character.charCodeAt(0) < 32)) fault('invalid_checks', `${label}.selector must be a nonempty CSS-selector string of at most300 characters, without control characters.`);
    if (step.action === 'assert_text') {
      if (typeof step.text !== 'string' || !step.text.trim() || step.text.length > 2000 || step.value !== undefined) fault('invalid_checks', `${label}.text must be a nonempty string of at most2000 characters for assert_text; omit "value".`);
      return { action: 'assert_text', selector: step.selector, text: step.text };
    }
    if (step.action === 'fill' || step.action === 'assert_value') {
      if (typeof step.value !== 'string' || step.value.length > 2000 || step.text !== undefined) fault('invalid_checks', `${label}.value is required as a string of at most2000 characters for ${step.action}; use "value", not "text".`);
      return { action: step.action, selector: step.selector, value: step.value };
    }
    if (step.text !== undefined || step.value !== undefined) fault('invalid_checks', `${label} with action ${step.action} accepts only "action" and "selector"; omit "text" and "value".`);
    return { action: step.action as 'click' | 'assert_visible', selector: step.selector };
  });
}

/** Never return parser-supplied identifiers, literals, paths, source or stack text. */
function safeInlineCompileFailure(error: unknown, index: number): string {
  let reason = 'JavaScript compilation failed';
  if (error instanceof SyntaxError) {
    const message = error.message;
    reason = 'JavaScript syntax error';
    if (/^Identifier '[^'\r\n]*' has already been declared$/.test(message)) reason = 'Duplicate declaration';
    else if (message === 'Unexpected end of input') reason = 'Unexpected end of input';
    else if (/^Unexpected token(?: .*)?$/.test(message)) reason = 'Unexpected token';
    else if (/^Unexpected identifier(?: '[^'\r\n]*')?$/.test(message)) reason = 'Unexpected identifier';
    else if (message === 'Invalid or unexpected token') reason = 'Invalid or unexpected token';
    else if (/^Invalid regular expression:/.test(message)) reason = 'Invalid regular expression';
    else if (message === 'Missing initializer in const declaration') reason = 'Missing declaration initializer';
  }
  let location = '';
  if (error instanceof Error && typeof error.stack === 'string') {
    // Only the engine's first header for our own generated filename is trusted.
    // Never search source/caret/stack-frame lines or infer a caret column.
    const header = error.stack.split('\n', 1)[0] ?? '';
    const matched = new RegExp(`^workspace-inline-${index}\\.js:([1-9]\\d{0,5})(?::([1-9]\\d{0,5}))?$`).exec(header);
    if (matched) location = ` at line ${Number(matched[1])}${matched[2] ? `, column ${Number(matched[2])}` : ''}`;
  }
  return `${reason} in inline script ${index}${location}.`;
}

/** Compile-only format checks. Never invoke Script.run* or execute untrusted code in Node. */
function staticHtmlChecks(content: string): WorkspaceCheck[] {
  const html = extractSingleFileHtml(content), trimmed = content.trim();
  const markup = trimmed.replace(/<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const complete = html === trimmed && /^(?:<!doctype\s+html\b[^>]*>\s*)?<html\b[^>]*>/i.test(trimmed) && /<\/html\s*>$/i.test(trimmed) && (markup.match(/<html\b/gi)?.length ?? 0) === 1 && (markup.match(/<\/html\s*>/gi)?.length ?? 0) === 1 && /<head\b[^>]*>[\s\S]*<\/head\s*>/i.test(markup) && /<body\b[^>]*>[\s\S]*<\/body\s*>/i.test(markup) && !/<!--|<(?:script|style|textarea|title)\b/i.test(markup);
  const checks: WorkspaceCheck[] = [{ name: 'Complete single HTML document', passed: complete, message: 'Format inspection only; browser behavior is checked separately.' }];
  const externalAttribute = /<(?:script|img|iframe|frame|audio|video|source|embed|object|link|base)\b[^>]*?\b(?:src|href|data)\s*=\s*(?:"(?!data:|#)[^"]*"|'(?!data:|#)[^']*'|(?!["'\s>]|data:|#)[^\s>]+)/i;
  const standalone = !externalAttribute.test(trimmed) && !/<(?:iframe|frame|embed|object|base)\b/i.test(markup) && !/@import\b|url\(\s*['"]?(?!data:|#|['"]?\s*\))[^\s)]+/i.test(trimmed);
  checks.push({ name: 'Standalone inline resources', passed: standalone, message: 'External assets and embedded frames are excluded; this inspection is not a security sandbox.' });
  let index = 0;
  for (const match of trimmed.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    index++;
    const type = match[1]!.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const mime = (type?.[1] ?? type?.[2] ?? type?.[3] ?? '').trim().toLowerCase();
    if (mime && !['text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript'].includes(mime)) {
      if (mime === 'application/json' || mime === 'application/ld+json') {
        let passed = false; try { JSON.parse(match[2]!); passed = true; } catch { /* Report the parse result without executing anything. */ }
        checks.push({ name: `JSON script ${index}`, passed });
      } else checks.push({ name: `Script ${index} supported classic format`, passed: false, message: 'Module and unknown script types are not checked by this compile-only verifier.' });
      continue;
    }
    const scope = 'This syntax-only check does not execute scripts. Actual declared browser interactions and assertions are reported separately.';
    let passed = false, message = scope;
    try { new Script(match[2]!, { filename: `workspace-inline-${index}.js` }); passed = true; }
    catch (error) { message = `${safeInlineCompileFailure(error, index)} ${scope}`; }
    checks.push({ name: `Inline classic script ${index} syntax`, passed, message });
    if (index >= 100) { checks.push({ name: 'Inline script count limit', passed: false }); break; }
  }
  return checks;
}

/** A bounded file capability, not an OS sandbox. No arbitrary program executes here. */
export function createWorkspaceTools(options: WorkspaceToolsOptions) {
  if (!isAbsolute(options.directory)) throw new Error('Workspace tools require an absolute private directory.');
  const root = resolve(options.directory), initial = lstatSync(root);
  if (initial.isSymbolicLink() || !initial.isDirectory() || realpathSync(root) !== root) throw new Error('Workspace tools require a real private directory.');
  let calls = 0, lane = Promise.resolve();
  function alive() { if (options.signal.aborted) fault('cancelled', 'This workspace operation was cancelled.'); }
  function rootIdentity() {
    alive(); const current = lstatSync(root);
    if (current.isSymbolicLink() || !current.isDirectory() || !sameDirectory(initial, current) || realpathSync(root) !== root) fault('workspace_changed', 'The private workspace directory changed. Start a new request.');
  }
  function location(path: string, directory = false): { full: string; parents: Array<{ path: string; identity: Stats }> } {
    rootIdentity(); const full = resolve(root, path), within = relative(root, full);
    if (within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) fault('invalid_path', 'The path leaves this worker workspace.');
    const segments = path ? path.split('/') : [], parents: Array<{ path: string; identity: Stats }> = [{ path: root, identity: initial }];
    for (let index = 0; index < segments.length - (directory ? 0 : 1); index++) {
      const parent = join(root, ...segments.slice(0, index + 1));
      const info = lstatSync(parent);
      if (info.isSymbolicLink() || !info.isDirectory() || realpathSync(parent) !== parent) fault('invalid_path', 'Workspace tools do not follow linked or missing parent directories.');
      parents.push({ path: parent, identity: info });
    }
    return { full, parents };
  }
  function parentsUnchanged(parents: Array<{ path: string; identity: Stats }>) {
    rootIdentity();
    for (const parent of parents) {
      const current = lstatSync(parent.path);
      if (current.isSymbolicLink() || !current.isDirectory() || !sameDirectory(parent.identity, current) || realpathSync(parent.path) !== parent.path) fault('workspace_changed', 'A workspace parent directory changed during this operation.');
    }
  }
  function read(path: string, missing = false): { content: string; sha256: string; info: Stats } | null {
    const { full, parents } = location(path);
    let before: Stats;
    try { before = lstatSync(full); } catch (error) { if (missing && (error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) fault('invalid_file', 'Only ordinary unlinked workspace text files can be used.');
    if (before.size > MAX_FILE_BYTES) fault('file_too_large', 'Workspace files are limited to250KiB.');
    const descriptor = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = fstatSync(descriptor);
      if (!sameFile(before, opened) || opened.nlink !== 1) fault('file_changed', 'The workspace file changed while it was opened.');
      // Fixed allocation also bounds reads when another local process grows the file.
      const allocation = Buffer.alloc(MAX_FILE_BYTES + 1);
      let length = 0;
      while (length < allocation.byteLength) {
        const count = readSync(descriptor, allocation, length, allocation.byteLength - length, length);
        if (!count) break;
        length += count;
      }
      const buffer = allocation.subarray(0, length);
      if (buffer.byteLength > MAX_FILE_BYTES) fault('file_too_large', 'Workspace files are limited to250KiB.');
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
      if (content.includes('\0')) fault('invalid_file', 'Binary files cannot be used by workspace text tools.');
      parentsUnchanged(parents);
      const current = lstatSync(full);
      if (current.isSymbolicLink() || !current.isFile() || current.nlink !== 1 || !sameFile(opened, fstatSync(descriptor)) || !sameFile(opened, current)) fault('file_changed', 'The workspace file changed while it was read.');
      return { content, sha256: hash(buffer), info: opened };
    } finally { closeSync(descriptor); }
  }
  async function allow(request: { title: string; description: string; paths: string[] }) {
    alive();
    let abort: () => void = () => {};
    const cancelled = new Promise<boolean>(resolveDecision => { abort = () => resolveDecision(false); options.signal.addEventListener('abort', abort, { once: true }); });
    try {
      const decision = await Promise.race([options.authorize(request), cancelled]);
      alive(); if (!decision) fault('permission_denied', 'The owner did not allow this exact workspace operation.');
    } finally { options.signal.removeEventListener('abort', abort); }
  }
  async function operation(name: string, raw: unknown): Promise<WorkspaceToolResult> {
    const evidence: WorkspaceToolEvidence = { id: randomUUID(), tool: name, kind: name === 'list_files' ? 'file-list' : name === 'read_file' ? 'file-read' : name === 'write_file' ? 'file-write' : 'html-static', status: 'failed', summary: '', createdAt: new Date().toISOString() };
    try {
      alive(); if (++calls > MAX_CALLS) fault('tool_budget_exhausted', 'This run reached its40-call workspace tool limit.');
      if (!['list_files', 'read_file', 'write_file', 'check_html'].includes(name)) fault('unknown_tool', 'This workspace tool is not available.');
      const args = validArguments(raw, name === 'write_file' ? ['path', 'content', 'expectedSha256'] : name === 'check_html' ? ['path', 'checks'] : ['path']);
      const path = portablePath(args.path, name === 'list_files'); evidence.path = path;
      const located = location(path, name === 'list_files');
      if (name === 'list_files') {
        await allow({ title: 'List worker workspace files', description: `Read directory names and bounded file metadata only. Directory: ${path || '(workspace root)'}`, paths: [located.full] });
        parentsUnchanged(located.parents);
        const entries: Array<{ path: string; type: 'file' | 'directory'; bytes?: number }> = [];
        let excluded = 0, scanned = 0, exhausted = false;
        const handle = opendirSync(located.full);
        try {
          for (; scanned < 300 && entries.length < 100; scanned++) {
            const entry = handle.readSync(); if (!entry) { exhausted = true; break; }
            const child = path ? `${path}/${entry.name}` : entry.name;
            try {
              portablePath(child); const info = lstatSync(join(located.full, entry.name));
              if (info.isSymbolicLink() || info.isFile() && info.nlink !== 1 || !info.isFile() && !info.isDirectory()) { excluded++; continue; }
              entries.push({ path: child, type: info.isDirectory() ? 'directory' : 'file', ...(info.isFile() ? { bytes: info.size } : {}) });
            } catch { excluded++; }
          }
        } finally { handle.closeSync(); }
        entries.sort((first, second) => first.path.localeCompare(second.path));
        parentsUnchanged(located.parents); evidence.status = 'recorded'; evidence.summary = `Listed ${entries.length} workspace entries.`;
        return { ok: true, data: { entries, truncated: !exhausted, excluded }, evidence };
      }
      if (name === 'write_file') {
        if (typeof args.content !== 'string' || args.content.includes('\0') || args.content !== new TextDecoder('utf-8', { ignoreBOM: true }).decode(Buffer.from(args.content)) || Buffer.byteLength(args.content) > MAX_WRITE_BYTES) fault('invalid_content', 'Provide complete UTF-8 text content of at most100KiB without binary NUL characters.');
        if (args.expectedSha256 !== undefined && args.expectedSha256 !== null && (typeof args.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(args.expectedSha256))) fault('invalid_arguments', 'Expected source version must be a SHA-256 or null for a new file.');
        const before = read(path, true), previous = before?.sha256 ?? null, expected = args.expectedSha256 === undefined ? previous : args.expectedSha256;
        if (expected !== previous) fault('file_conflict', 'The file differs from the expected version. Read it again before proposing a replacement.');
        const nextHash = hash(args.content), bytes = Buffer.byteLength(args.content);
        await allow({ title: `${before ? 'Replace' : 'Create'} workspace file ${path}`, description: `Exact one-time workspace file change.\nPath: ${path}\nPrevious SHA-256: ${previous ?? '(new file)'}\nNew SHA-256: ${nextHash}\nNew UTF-8 bytes: ${bytes}\nThe complete proposed content follows; no shell command will run.\n\n${args.content}`, paths: [located.full] });
        parentsUnchanged(located.parents);
        if ((read(path, true)?.sha256 ?? null) !== previous) fault('file_conflict', 'The file changed while the owner reviewed it. No replacement was applied.');
        const temporary = join(resolve(located.full, '..'), `ao-write-${randomUUID()}.tmp`);
        let created = false;
        try {
          const descriptor = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600); created = true;
          try { writeFileSync(descriptor, args.content, 'utf8'); fsyncSync(descriptor); } finally { closeSync(descriptor); }
          parentsUnchanged(located.parents);
          if ((read(path, true)?.sha256 ?? null) !== previous) fault('file_conflict', 'The file changed before its replacement. No replacement was applied.');
          alive(); renameSync(temporary, located.full); created = false;
          const saved = read(path);
          if (saved?.sha256 !== nextHash) fault('file_changed', 'The saved file changed before it could be verified.');
        } finally { if (created) { try { unlinkSync(temporary); } catch { /* Preserve the original failure. */ } } }
        evidence.status = 'recorded'; evidence.sourceSha256 = nextHash; evidence.summary = `Saved ${bytes} UTF-8 bytes after an exact owner-approved change.`;
        return { ok: true, data: { path, bytes, sha256: nextHash, previousSha256: previous }, evidence };
      }
      const before = read(path)!; evidence.sourceSha256 = before.sha256;
      if (name === 'read_file') {
        await allow({ title: `Read workspace file ${path}`, description: `Read this exact workspace text file into this worker's current conversation.\nPath: ${path}\nSHA-256: ${before.sha256}\nUTF-8 bytes: ${before.info.size}\nAt most30000 bytes will be returned; truncation is explicitly reported.`, paths: [located.full] });
        parentsUnchanged(located.parents);
        const current = read(path)!; if (current.sha256 !== before.sha256) fault('file_conflict', 'The file changed while the owner reviewed the read request.');
        const buffer = Buffer.from(current.content), selected = buffer.subarray(0, MAX_READ_BYTES);
        let end = selected.byteLength;
        while (end > 0 && end < buffer.byteLength && (buffer[end]! & 0xc0) === 0x80) end--;
        evidence.status = 'recorded'; evidence.summary = `Read ${end} of ${buffer.byteLength} UTF-8 bytes.`;
        return { ok: true, data: { path, content: buffer.subarray(0, end).toString('utf8'), sha256: current.sha256, bytes: buffer.byteLength, truncated: end < buffer.byteLength }, evidence };
      }
      const steps = browserSteps(args.checks);
      if (steps.length && !options.browserCheck) fault('browser_unavailable', 'No protected browser verifier is connected. No browser checks were executed.');
      await allow({ title: `Check workspace HTML ${path}`, description: `Check this exact HTML source.\nPath: ${path}\nSHA-256: ${before.sha256}\nStatic checks inspect document format/resources and compile classic scripts without executing them.${steps.length ? `\nThe isolated browser will execute this HTML with these exact declarative steps:\n${JSON.stringify(steps, null, 2)}` : '\nNo script or browser code will execute.'}\nPassing these checks does not establish full product acceptance.`, paths: [located.full] });
      parentsUnchanged(located.parents);
      const current = read(path)!; if (current.sha256 !== before.sha256) fault('file_conflict', 'The file changed while the owner reviewed the check request.');
      const checks = staticHtmlChecks(current.content);
      let passed = checks.every(check => check.passed);
      if (passed && steps.length) {
        alive(); const browser = await options.browserCheck!({ html: current.content, checks: steps.map(step => ({ ...step })), signal: options.signal }); alive();
        if (!browser || typeof browser.passed !== 'boolean' || !Array.isArray(browser.checks) || browser.checks.length > 40 || browser.checks.some(check => typeof check.name !== 'string' || check.name.length > 500 || typeof check.passed !== 'boolean' || check.message !== undefined && (typeof check.message !== 'string' || check.message.length > 2000))) fault('invalid_browser_evidence', 'The protected browser did not return bounded verification evidence.');
        checks.push(...browser.checks); passed = browser.passed && browser.checks.length > 0 && browser.checks.every(check => check.passed); evidence.kind = 'html-browser'; evidence.browserSteps = steps.map(step => ({ ...step }));
      }
      parentsUnchanged(located.parents);
      const changed = read(path)!.sha256 !== current.sha256;
      if (changed) { checks.push({ name: 'Workspace source unchanged after verification', passed: false, message: 'Checks describe the recorded source snapshot; the current workspace file changed and must be checked again.' }); passed = false; }
      evidence.status = passed ? 'passed' : 'failed'; evidence.checks = checks; evidence.summary = `${passed ? 'Passed' : 'Failed'} ${checks.length} ${evidence.kind === 'html-browser' ? 'static/browser' : 'static-only'} checks on the exact recorded source. Overall product acceptance remains with the owner.`;
      return { ok: passed, data: { path, sha256: current.sha256, passed, scope: evidence.kind === 'html-browser' ? 'declared-browser-checks' : 'static-only', checks, ...(steps.length && evidence.kind !== 'html-browser' ? { browserSkipped: true } : {}) }, evidence, artifact: { path, content: current.content, sha256: current.sha256 } };
    } catch (error) {
      const known = error instanceof ToolFault;
      const code = known ? error.code : 'workspace_operation_failed', message = known ? error.message : 'The workspace operation could not safely complete. Check the file and existing parent directory, then propose a fresh operation.';
      evidence.status = code === 'permission_denied' ? 'denied' : 'failed'; evidence.summary = message;
      return { ok: false, error: { code, message }, evidence };
    }
  }
  return {
    execute(name: string, args: unknown): Promise<WorkspaceToolResult> {
      const result = lane.then(() => operation(name, args));
      lane = result.then(() => {}, () => {});
      return result;
    },
  };
}
