import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { DesktopJobInfo, DesktopLogin, DesktopModelDownload, DesktopPermission, DesktopProvider, DesktopProviderStatus } from '@amp/office-contracts';
import { boundSavedOutput, OUTPUT_EMPTY_WARNING, OUTPUT_SIZE_WARNING, OUTPUT_TOKEN_LIMIT_WARNING } from '@amp/office-contracts';
import type { ProviderPollInput, ProviderRunInput, ProviderRunResult } from '../../office-api/src/providers/index.js';
import { CodexRpc, record, type RpcRecord, type RpcRequest } from './runtimes/rpc.js';
import { commandOutput, findDesktopCommand, isOfficialAuthUrl, startProcess, subscriptionEnvironment, type DesktopCommand } from './runtimes/process.js';
import { codexScopedConfiguration } from './runtimes/codex-policy.js';
import { concurrencyLimit, ollamaMetadata, ollamaPullProgress, ollamaRemote, ollamaThinking, type OllamaModelMetadata } from './runtimes/ollama.js';
import { collectNativeModels, isLocalModelIdentifier, isNativeModelIdentifier, listCodexModels, type NativeModelCatalog } from './runtimes/model-catalog.js';
import { LOCAL_MODEL_CONTEXT_TOKENS, LOCAL_MODEL_INPUT_BYTES } from '../../office-api/src/delivery-workflow.js';
import { createWorkspaceTools, workspaceToolDefinitions, type BrowserCheckInput, type BrowserCheckResult } from './workspace-tools.js';
import { fetchLocalOllama, LocalOllamaHttpError } from './local-ollama-http.js';

export interface JobScope { projectId: string; workerId: string; workDirectory: string; expectedAccount?: string; /** Trusted workflow flag; never accepted directly from a renderer request. */ workspaceTools?: boolean; }
interface StoredJob extends DesktopJobInfo {
  requestId: string;
  status: ProviderRunResult['status'];
  output: string;
  error: string | null;
  createdAt: string;
}
interface StoredState { version: 1; jobs: StoredJob[]; sessions: Record<string, string>; }
type PermissionDecision = 'allow-once' | 'deny';
interface PendingPermission { view: DesktopPermission; answer: (allow: boolean) => void; }
interface ClaudePermissionContext { signal: AbortSignal; title?: string; displayName?: string; description?: string; blockedPath?: string; toolUseID: string; }
interface ClaudeQueryLike extends AsyncGenerator<unknown, void, unknown> {
  supportedModels(): Promise<unknown>;
  accountInfo(): Promise<unknown>;
  close(): void;
}
interface ClaudeOptions {
  cwd: string;
  pathToClaudeCodeExecutable?: string;
  permissionMode: 'default';
  systemPrompt: { type: 'preset'; preset: 'claude_code'; append: string };
  settingSources: [];
  strictMcpConfig: true;
  mcpServers: Record<string, never>;
  env: NodeJS.ProcessEnv;
  model?: string;
  resume?: string;
  abortController: AbortController;
  includePartialMessages: true;
  maxTurns: number;
  canUseTool: (name: string, input: RpcRecord, context: ClaudePermissionContext) => Promise<{ behavior: 'allow'; updatedInput: RpcRecord; toolUseID: string } | { behavior: 'deny'; message: string; interrupt: boolean; toolUseID: string }>;
}
export type DesktopClaudeQuery = (input: { prompt: string | AsyncIterable<unknown>; options: ClaudeOptions }) => ClaudeQueryLike;
export interface DesktopRuntimeOptions {
  stateDirectory: string;
  openExternal: (url: string) => Promise<void>;
  /** Only the native host supplies this callback, never renderer-controlled argv. */
  openTerminal?: (input: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) => Promise<void>;
  toolPaths?: Partial<Record<'codex' | 'claude-code', string>>;
  /** Explicit injection is for protocol tests and trusted native packaging only. */
  commands?: Partial<Record<'codex' | 'claude-code', DesktopCommand | null>>;
  fetcher?: typeof fetch;
  claudeQuery?: DesktopClaudeQuery;
  /** Protocol-fixture opt-in only; also requires an injected query implementation. */
  testOnlyClaudeSubscription?: boolean;
  baseEnvironment?: NodeJS.ProcessEnv;
  runTimeoutMs?: number;
  /** Maximum wait for confirmed cancellation; the owned work remains busy after a timeout. */
  stopTimeoutMs?: number;
  getOllamaBaseUrl?: () => string;
  beforeOllamaStart?: () => void | Promise<void>;
  beforeOllamaDownload?: () => void | Promise<void>;
  browserCheck?: (input: BrowserCheckInput) => Promise<BrowserCheckResult>;
}
export interface DesktopRuntimes {
  status(): Promise<DesktopProviderStatus[]>;
  /** Refreshes Office discovery only; native caches, sign-in and jobs are preserved. */
  refreshModels(): Promise<DesktopProviderStatus[]>;
  login(provider: DesktopProvider): Promise<DesktopLogin>;
  openOfficialTool(provider: 'claude-code'): Promise<void>;
  logout(provider: DesktopProvider): Promise<void>;
  pullModel(model: string): Promise<DesktopModelDownload>;
  pullModels(models: string[]): Promise<DesktopModelDownload[]>;
  cancelDownload(id: string): Promise<void>;
  downloads(): DesktopModelDownload[];
  permissions(): DesktopPermission[];
  decidePermission(id: string, decision: PermissionDecision): Promise<void>;
  start(input: ProviderRunInput, scope: JobScope): Promise<ProviderRunResult>;
  poll(input: ProviderPollInput): Promise<ProviderRunResult>;
  jobInfo(id: string): DesktopJobInfo | undefined;
  /** Optional only for older controlled adapters; the production runtime implements this. */
  cancelJob?(id: string): Promise<void>;
  /** Includes terminal jobs whose owned teardown has not yet completed. */
  isJobActive?(id: string): boolean;
  hasActiveWork(): boolean;
  dispose(): Promise<void>;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text = (value: unknown) => typeof value === 'string' ? value : '';
const records = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const localModel = isLocalModelIdentifier;
const remoteModel = ollamaRemote;
const accountIdentity = (account: RpcRecord) => {
  const id = text(account.accountId) || text(account.id), email = text(account.email), workspace = text(account.workspaceName);
  const identity = id || (email && workspace ? `${email} (${workspace})` : email);
  return identity.length <= 320 ? identity : `native-account:${createHash('sha256').update(JSON.stringify({ id, email, workspace })).digest('hex')}`;
};
function codexAccount(response: RpcRecord): RpcRecord {
  const account = record(response.account), routingId = text(record(response.workspaceRouting).chatgptAccountId);
  return account.type === 'chatgpt' && !text(account.accountId) && !text(account.id) && routingId ? { ...account, accountId: routingId } : account;
}
function requireAccount(scope: JobScope, account: RpcRecord) {
  if (!accountIdentity(account)) throw new RuntimeError('The native provider did not identify its signed-in account. Refresh or reconnect this provider.');
  if (scope.expectedAccount && scope.expectedAccount !== accountIdentity(account)) throw new RuntimeError('The native provider account changed. Reconnect this provider before starting more work.');
}
function claudeSubscription(account: RpcRecord) {
  return account.apiProvider === 'firstParty' && account.apiKeySource === 'none';
}
async function bounded<T>(promise: Promise<T>, message: string, milliseconds = 20_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new RuntimeError(message)), milliseconds); })]); }
  finally { clearTimeout(timer); }
}
/** No user prompt leaves this gate until native account metadata has been checked. */
function promptGate(content?: string) {
  let release: () => void = () => {};
  const waiting = new Promise<void>(ready => { release = ready; });
  let allowed = false, settled = false;
  const finish = (allow: boolean) => { if (settled) return; settled = true; allowed = allow; release(); };
  return { release: () => finish(true), cancel: () => finish(false), iterable: { async *[Symbol.asyncIterator]() { await waiting; if (allowed && content !== undefined) yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }; } } };
}
function nativeProvider(input: ProviderRunInput): DesktopProvider {
  if (input.runtime === 'desktop-codex' && input.provider === 'openai') return 'codex';
  if (input.runtime === 'desktop-claude' && input.provider === 'anthropic') return 'claude-code';
  if (input.runtime === 'ollama' && input.provider === 'ollama') return 'ollama';
  throw new Error('This request is not a matching local desktop runtime.');
}
function safeMessage(error: unknown, fallback: string): string {
  // Deliberately do not display raw provider errors: they may contain auth data.
  return error instanceof RuntimeError || error instanceof LocalOllamaHttpError ? error.message : fallback;
}
function ollamaContextBudget(rawModelInfo: RpcRecord, build: boolean) {
  const reported = Object.entries(record(rawModelInfo.model_info)).filter(([key, value]) => key.endsWith('.context_length') && typeof value === 'number' && Number.isSafeInteger(value) && value > 0).map(([, value]) => Number(value));
  const reportedContext = reported.length ? Math.min(...reported) : null;
  // Only an explicit tool build with actual sufficient metadata may use the
  // larger bounded history. Unknown/small models and ordinary chat keep the
  // existing conservative budget; a model label is never capability evidence.
  const expandedBuild = build && reportedContext !== null && reportedContext >= 32_768;
  const contextTokens = Math.min(expandedBuild ? 32_768 : LOCAL_MODEL_CONTEXT_TOKENS, reportedContext ?? Infinity);
  const byteBudget = Math.min(expandedBuild ? 60_000 : LOCAL_MODEL_INPUT_BYTES, Math.max(0, (contextTokens - Math.min(1_024, Math.floor(contextTokens / 2))) * 2));
  return { contextTokens, byteBudget, reportedContext };
}
class RuntimeError extends Error {}
const persistenceFailureMessage = 'The local runtime could not save its recent state. Check disk space and permissions, then review the saved run before continuing. Durability is not confirmed.';
function subscriptionStatus(provider: DesktopProvider, message: string, installed = true): DesktopProviderStatus {
  return { provider, installed, authenticated: false, authMode: 'none', status: installed ? 'signed-out' : 'missing', models: [], message };
}
function prompt(input: ProviderRunInput, resumed: boolean) {
  return resumed ? input.messages.at(-1)?.content ?? '' : input.messages.map(message => `${message.role.toUpperCase()}:\n${message.content}`).join('\n\n');
}

export function createDesktopRuntimes(options: DesktopRuntimeOptions): DesktopRuntimes {
  if (!isAbsolute(options.stateDirectory)) throw new Error('The local runtime state path must be absolute.');
  mkdirSync(options.stateDirectory, { recursive: true, mode: 0o700 });
  const stateFile = join(options.stateDirectory, 'jobs.json');
  const state: StoredState = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) as StoredState : { version: 1, jobs: [], sessions: {} };
  if (state.version !== 1 || !Array.isArray(state.jobs) || !state.sessions || typeof state.sessions !== 'object' || state.jobs.some(job => typeof job.id !== 'string' || !job.id.startsWith('desktop_') || !['codex', 'claude-code', 'ollama'].includes(job.provider))) throw new Error('The local runtime state is invalid. Restore its backup before continuing.');
  const jobs = new Map(state.jobs.map(job => [job.id, job]));
  const pending = new Map<string, PendingPermission>();
  const logins = new Map<DesktopProvider, DesktopLogin>();
  const downloads = new Map<string, DesktopModelDownload>();
  const downloadQueue: string[] = [];
  let downloadPump: Promise<void> | null = null;
  const modelMetadata = new Map<string, { key: string; at: number; value: OllamaModelMetadata }>();
  const pendingMetadata = new Map<string, Promise<OllamaModelMetadata>>();
  const inspectModel = concurrencyLimit(3);
  const cancellation = new Map<string, () => void>();
  // A terminal response is distinct from teardown. Keep the operational slot
  // until its stream, tool callback and owned native process have actually ended.
  const completions = new Map<string, Promise<void>>();
  const nativeProcesses = new Set<CodexRpc>();
  const claudeProcesses = new Set<ClaudeQueryLike>();
  const env = subscriptionEnvironment(options.baseEnvironment);
  const fetcher = options.fetcher ?? fetchLocalOllama;
  const claudeSubscriptionAllowed = options.testOnlyClaudeSubscription === true && typeof options.claudeQuery === 'function';
  let disposed = false, control: Promise<CodexRpc> | null = null, statusCache: { at: number; value: DesktopProviderStatus[] } | null = null;
  let statusReading: Promise<DesktopProviderStatus[]> | null = null;
  let codexAuthGeneration = 0;
  let codexCatalog: { key: string; value: NativeModelCatalog; checkedAt: string } | null = null;
  const invalidateCodexCatalog = () => { codexAuthGeneration++; codexCatalog = null; };
  let lastOllamaBaseUrl = '';
  let streamCheckpointTimer: NodeJS.Timeout | undefined;
  const streamCheckpointDirty = new Set<string>(), streamCheckpointFailures = new Set<string>();
  function ollamaBaseUrl() {
    const url = new URL(options.getOllamaBaseUrl?.() ?? 'http://127.0.0.1:11434');
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new RuntimeError('The local model service is not ready on its private loopback endpoint.');
    const base = url.origin;
    if (base !== lastOllamaBaseUrl) { lastOllamaBaseUrl = base; statusCache = null; modelMetadata.clear(); pendingMetadata.clear(); }
    return base;
  }
  const command = (provider: 'codex' | 'claude-code') => Object.hasOwn(options.commands ?? {}, provider) ? options.commands?.[provider] ?? null : findDesktopCommand(provider, options.toolPaths?.[provider]);
  const save = () => {
    if (streamCheckpointTimer) { clearTimeout(streamCheckpointTimer); streamCheckpointTimer = undefined; }
    state.jobs = [...jobs.values()];
    const temporary = `${stateFile}.tmp`;
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
    renameSync(temporary, stateFile); chmodSync(stateFile, 0o600);
    streamCheckpointDirty.clear(); streamCheckpointFailures.clear();
  };
  // Only transient text deltas are coalesced, with a checkpoint scheduled after
  // 250 ms. Event-loop/I/O delay or a failed write can extend that window; a
  // crash may lose recent unflushed text. Reservations, permissions, session IDs,
  // terminal states, cancellation and shutdown still flush through save().
  const checkpointStreamOutput = (job: StoredJob) => {
    if (disposed || job.status !== 'running') return;
    streamCheckpointDirty.add(job.id);
    if (streamCheckpointTimer) return;
    streamCheckpointTimer = setTimeout(() => {
      streamCheckpointTimer = undefined;
      try { save(); }
      catch { for (const id of streamCheckpointDirty) streamCheckpointFailures.add(id); }
    }, 250);
    streamCheckpointTimer.unref();
  };
  // A new desktop process cannot attest that an old child is still running.
  let interrupted = false;
  for (const job of jobs.values()) if (job.status === 'running') {
    job.status = 'failed'; job.error = 'The desktop app stopped before this run completed. Review the saved output and start another request to continue.'; interrupted = true;
  }
  if (interrupted) save();
  const addObservation = (job: StoredJob, message: string) => { job.observations.push(message.slice(0, 800)); if (job.observations.length > 80) job.observations.shift(); save(); };
  const sessionKey = (provider: DesktopProvider, scope: JobScope, account: RpcRecord) => `${provider}:${scope.projectId}:${scope.workerId}:${createHash('sha256').update(accountIdentity(account)).digest('hex')}`;
  const result = (job: StoredJob): ProviderRunResult => ({ status: job.status, providerSessionId: job.id, output: job.output, error: job.error ?? (job.status === 'running' && streamCheckpointFailures.has(job.id) ? 'Recent streaming output is visible but its local checkpoint could not be saved. Check disk space and permissions before continuing.' : null), ...(job.status === 'running' && [...pending.values()].some(item => item.view.jobId === job.id) ? { needsAction: true } : {}) });
  const setOutput = (job: StoredJob, value: string, append = false) => {
    if (job.status === 'cancelled') return;
    const previousLimit = job.error === OUTPUT_SIZE_WARNING;
    const saved = boundSavedOutput(value); job.output = saved.output;
    if (saved.truncated || append && previousLimit) job.error = OUTPUT_SIZE_WARNING;
    else if (previousLimit) job.error = null;
  };
  const update = (job: StoredJob, status: StoredJob['status'], error: string | null = null) => {
    // A late stream or native completion cannot revive a cancelled run.
    if (job.status === 'cancelled') return;
    job.status = status;
    job.error = error ?? (status === 'completed' ? job.error ?? (!job.output.trim() ? OUTPUT_EMPTY_WARNING : null) : null); save();
    if (status !== 'running') for (const [id, permission] of pending) if (permission.view.jobId === job.id) { pending.delete(id); permission.answer(false); }
  };
  async function ask(job: StoredJob, kind: DesktopPermission['kind'], title: string, description: string, details: { command?: string; paths?: string[]; fullWorkspaceChange?: boolean } = {}, signal?: AbortSignal): Promise<boolean> {
    if (disposed || signal?.aborted) return false;
    save();
    const id = randomUUID();
    return new Promise(resolveDecision => {
      let answered = false;
      const answer = (allow: boolean) => {
        if (answered) return; answered = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
        pending.delete(id);
        let recorded = false;
        try { addObservation(job, `${allow ? 'Owner allowed' : 'Denied or expired'} one native ${kind} request: ${title}`); recorded = true; }
        catch {
          // addObservation appended before the failed write. Preserve the actual
          // fail-closed outcome if a later successful checkpoint saves memory.
          job.observations[job.observations.length - 1] = `Native ${kind} request denied because its decision could not be saved: ${title}`.slice(0, 800);
          job.error = persistenceFailureMessage; throw new RuntimeError(persistenceFailureMessage);
        }
        finally { resolveDecision(recorded && allow); }
      };
      const abort = () => { try { answer(false); } catch { job.error = persistenceFailureMessage; } };
      const timer = setTimeout(abort, 15 * 60_000); timer.unref();
      signal?.addEventListener('abort', abort, { once: true });
      const descriptionLimit = details.fullWorkspaceChange && job.provider === 'ollama' && job.workspaceTools ? 120_000 : 8_000;
      if (description.length > descriptionLimit && details.fullWorkspaceChange) { answer(false); return; }
      pending.set(id, { view: { id, jobId: job.id, projectId: job.projectId, workerId: job.workerId, provider: job.provider, kind, title: title.slice(0, 240), description: description.slice(0, descriptionLimit), createdAt: new Date().toISOString(), ...(details.command ? { command: details.command.slice(0, 8_000) } : {}), ...(details.paths ? { paths: details.paths.slice(0, 30).map(value => value.slice(0, 1_000)) } : {}) }, answer });
    });
  }
  async function codexControl() {
    if (disposed) throw new RuntimeError('The desktop runtime is shutting down.');
    if (!control) control = (async () => {
      const tool = command('codex'); if (!tool) throw new RuntimeError('Codex is not installed. Install the official tool or reinstall the desktop app.');
      const rpc = new CodexRpc(tool, env);
      nativeProcesses.add(rpc);
      void rpc.stopped.then(() => nativeProcesses.delete(rpc));
      rpc.exits.add(() => { control = null; statusCache = null; invalidateCodexCatalog(); });
      rpc.notifications.add((method, params) => {
        if (method === 'account/login/completed') {
          invalidateCodexCatalog();
          const login = logins.get('codex'); if (!login || text(params.loginId) !== login.id) return;
          login.status = params.success === true ? 'completed' : 'failed';
          login.message = params.success === true ? 'Sign-in completed. Refresh the connection to verify its subscription account.' : 'Codex sign-in was not completed. Start sign-in again.';
          statusCache = null;
        }
        if (method === 'account/updated') { statusCache = null; invalidateCodexCatalog(); }
      });
      try { await rpc.initialize(); return rpc; } catch (error) { rpc.close(); control = null; throw error; }
    })();
    return control;
  }
  async function codexStatus(): Promise<DesktopProviderStatus> {
    if (!command('codex')) return subscriptionStatus('codex', 'The official Codex runtime is not installed.', false);
    let rpc: CodexRpc, account: RpcRecord, response: RpcRecord;
    try {
      rpc = await codexControl(); response = await rpc.request('account/read', { refreshToken: false }); account = codexAccount(response);
      if (account.type !== 'chatgpt') { invalidateCodexCatalog(); return subscriptionStatus('codex', account.type === 'apiKey' ? 'Codex is using an API credential. Sign in with ChatGPT to use the subscription lane.' : 'Sign in to the official Codex runtime with ChatGPT.'); }
      if (!accountIdentity(account)) {
        invalidateCodexCatalog();
        return { ...subscriptionStatus('codex', 'Codex reports ChatGPT sign-in, but its native runtime did not identify the account owner. Refresh or reconnect the official native account before using this connection.'), status: 'error' };
      }
    } catch { invalidateCodexCatalog(); return { ...subscriptionStatus('codex', 'Codex could not verify its native sign-in. Refresh the native account or sign in again.'), status: 'error' }; }
    // Stable account/read has no stable ID in some Codex versions. Never cache by
    // email alone or across an auth/process generation, and never read token files.
    const generation = codexAuthGeneration;
    const key = createHash('sha256').update(JSON.stringify({ generation, id: text(account.accountId) || text(account.id) || text(record(response.workspaceRouting).chatgptAccountId), email: text(account.email), plan: text(account.planType), workspace: text(account.workspaceName) })).digest('hex');
    if (codexCatalog && codexCatalog.key !== key) codexCatalog = null;
    const signedIn = { provider: 'codex' as const, installed: true, authenticated: true, authMode: 'subscription' as const, status: 'ready' as const, account: accountIdentity(account), message: 'Signed in to the official local Codex runtime with ChatGPT. Plan and model limits still apply.' };
    try {
      const catalog = await listCodexModels(params => rpc.request('model/list', { ...params }));
      if (generation !== codexAuthGeneration) return { ...subscriptionStatus('codex', 'The native account changed during model discovery. Refresh its identity.'), status: 'error' };
      const checkedAt = new Date().toISOString(); codexCatalog = { key, value: catalog, checkedAt };
      return { ...signedIn, models: catalog.models, modelDescriptors: catalog.modelDescriptors, modelCatalog: { status: 'fresh', checkedAt, ...(catalog.incomplete ? { incomplete: true } : {}), message: `Models reported by the official native runtime; refreshing Office does not bypass its upstream cache.${catalog.incomplete ? ' The returned inventory is incomplete or exceeded its safe display limits.' : ''}` } };
    } catch {
      if (generation !== codexAuthGeneration) return { ...subscriptionStatus('codex', 'The native account changed during model discovery. Refresh its identity.'), status: 'error' };
      const cached = codexCatalog?.key === key ? codexCatalog : null;
      return { ...signedIn, models: cached?.value.models ?? [], modelDescriptors: cached?.value.modelDescriptors ?? [], modelCatalog: { status: cached ? 'stale' : 'unavailable', ...(cached ? { checkedAt: cached.checkedAt } : {}), ...(cached?.value.incomplete ? { incomplete: true } : {}), message: cached ? 'Native model discovery failed temporarily. Showing the last verified inventory from this account and auth session; refresh to retry.' : 'The subscription account is verified, but its native model inventory is unavailable. Refresh models to retry.' } };
    }
  }
  async function claudeAuth(): Promise<{ ready: boolean; message: string }> {
    const tool = command('claude-code'); if (!tool) return { ready: false, message: 'The official Claude Code runtime is not installed.' };
    try {
      const response = await commandOutput(tool, ['auth', 'status'], env);
      const status = record(JSON.parse(response.stdout));
      return status.authMethod === 'claude.ai' && response.code === 0
        ? { ready: true, message: 'Signed in to official local Claude Code with a Claude subscription.' }
        : { ready: false, message: 'Sign in to official Claude Code with your Claude account. API-key and token overrides are not used in this subscription lane.' };
    } catch { return { ready: false, message: 'Claude Code could not verify its native sign-in. Complete native sign-in and refresh.' }; }
  }
  async function claudeFactory() {
    if (!claudeSubscriptionAllowed || !options.claudeQuery) throw new RuntimeError('Anthropic provider approval is required before this third-party app can offer Claude subscription sessions.');
    if (disposed) throw new RuntimeError('The desktop runtime is shutting down.');
    const factory = options.claudeQuery;
    return (input: Parameters<DesktopClaudeQuery>[0]) => { if (disposed) throw new RuntimeError('The desktop runtime is shutting down.'); const query = factory(input); claudeProcesses.add(query); return query; };
  }
  function claudeOptions(cwd: string, controller: AbortController): ClaudeOptions {
    const tool = command('claude-code');
    return { cwd, ...(tool && tool.args.length === 0 ? { pathToClaudeCodeExecutable: tool.command } : {}), permissionMode: 'default', systemPrompt: { type: 'preset', preset: 'claude_code', append: '' }, settingSources: [], strictMcpConfig: true, mcpServers: {}, env, abortController: controller, includePartialMessages: true, maxTurns: 30, canUseTool: async (_name, _input, context) => ({ behavior: 'deny', message: 'No desktop request is active.', interrupt: true, toolUseID: context.toolUseID }) };
  }
  async function claudeStatus(): Promise<DesktopProviderStatus> {
    if (!claudeSubscriptionAllowed) {
      const installed = !!command('claude-code');
      return { ...subscriptionStatus('claude-code', 'Anthropic provider approval is required to connect Claude subscriptions inside this third-party app. You can open the unmodified official Claude Code tool separately.', installed), requiresProviderApproval: true };
    }
    if (!command('claude-code')) return subscriptionStatus('claude-code', 'The official Claude Code runtime is not installed.', false);
    const auth = await claudeAuth(); if (!auth.ready) return subscriptionStatus('claude-code', auth.message);
    const controller = new AbortController();
    let query: ClaudeQueryLike | undefined;
    const gate = promptGate();
    try {
      query = (await claudeFactory())({ prompt: gate.iterable, options: claudeOptions(options.stateDirectory, controller) });
      const account = record(await bounded(query.accountInfo(), 'Claude Code account discovery timed out.'));
      if (!claudeSubscription(account)) return subscriptionStatus('claude-code', 'Claude Code selected an API or external provider. Sign in with your Claude subscription.');
      if (!accountIdentity(account)) throw new RuntimeError('Claude Code did not identify its signed-in account.');
      const models = [...new Set(records(await bounded(query.supportedModels(), 'Claude Code model discovery timed out.')).map(model => text(model.value)).filter(isNativeModelIdentifier))];
      return { provider: 'claude-code', installed: true, authenticated: true, authMode: 'subscription', status: 'ready', models, ...(accountIdentity(account) ? { account: accountIdentity(account) } : {}), message: auth.message };
    } catch { return { ...subscriptionStatus('claude-code', 'Native Claude sign-in was recognized, but account or model discovery failed. Refresh before connecting.'), status: 'error' }; }
    finally { controller.abort(); if (query) { query.close(); claudeProcesses.delete(query); } gate.cancel(); }
  }
  async function ollamaJson(path: string, init: RequestInit = {}, timeout = 5_000) {
    const response = await fetcher(`${ollamaBaseUrl()}${path}`, { ...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(timeout) });
    if (!response.ok) throw new RuntimeError(response.status === 404 ? 'The local model is not installed. Download it first.' : 'The local Ollama service rejected the request.');
    return response;
  }
  async function ollamaStatus(): Promise<DesktopProviderStatus> {
    try {
      const response = await ollamaJson('/api/tags');
      const payload = record(await response.json());
      if (!Array.isArray(payload.models)) throw new Error('invalid local model catalog');
      const localEntries = records(payload.models).filter(model => !remoteModel(model) && !(isNativeModelIdentifier(model.name) && !localModel(model.name)));
      const inventory = collectNativeModels(localEntries.map(model => model.name));
      const allowed = new Set(inventory.models.filter(localModel));
      const entries = [...new Map(localEntries.filter(model => allowed.has(text(model.name))).map(model => [text(model.name), model])).values()];
      const deadline = AbortSignal.timeout(15_000);
      const inspected = await Promise.all(entries.map(async entry => {
        const name = text(entry.name), key = text(entry.digest) || `${text(entry.modified_at)}:${String(entry.size ?? '')}`;
        const listed = ollamaMetadata(entry);
        if (listed.capabilities) return { name, metadata: listed };
        const cached = modelMetadata.get(name);
        if (cached?.key === key && Date.now() - cached.at < 60_000) return { name, metadata: cached.value };
        const identity = `${name}\0${key}`;
        try {
          let reading = pendingMetadata.get(identity);
          if (!reading) {
            reading = inspectModel(async () => {
              if (deadline.aborted || disposed) throw new Error('Metadata discovery stopped.');
              return ollamaMetadata(await (await ollamaJson('/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name }), signal: deadline })).json());
            });
            pendingMetadata.set(identity, reading);
          }
          const metadata = await reading;
          if (metadata.capabilities) modelMetadata.set(name, { key, at: Date.now(), value: metadata });
          return { name, metadata };
        } catch { return { name, metadata: null }; }
        finally { pendingMetadata.delete(identity); }
      }));
      const present = new Set(entries.map(entry => text(entry.name)));
      for (const name of modelMetadata.keys()) if (!present.has(name)) modelMetadata.delete(name);
      const models = inspected.filter(entry => entry.metadata && !entry.metadata.remote && entry.metadata.capabilities?.includes('completion')).map(entry => entry.name);
      const installedModels = inspected.filter(entry => !entry.metadata?.remote).map(entry => entry.name);
      const incomplete = inventory.incomplete || inspected.some(entry => !entry.metadata || !entry.metadata.capabilities);
      const unavailable = entries.length - models.length;
      const message = models.length ? `Local text chat models are available on this computer. No provider inference key is used.${unavailable ? ' Models without verified local text completion are excluded.' : ''}` : entries.length ? 'No installed model has verified local text completion support. Embedding-only, image-only and unknown models cannot be used in worker chat. Update Ollama or download a supported chat model.' : 'Ollama is running. Download a local text chat model to start working.';
      return { provider: 'ollama', installed: true, authenticated: true, authMode: 'local', status: 'ready', models, installedModels, modelDescriptors: models.map(id => ({ id })), modelCatalog: { status: 'fresh', checkedAt: new Date().toISOString(), ...(incomplete ? { incomplete: true } : {}), message: `Installed models with locally verified text completion.${incomplete ? ' Some installed models could not be inspected or exceeded inventory limits.' : ''}` }, message };
    } catch { return { ...subscriptionStatus('ollama', 'Start or install Ollama on this computer to use free local models.', false), modelCatalog: { status: 'unavailable', message: 'The local installed-model inventory could not be read.' } }; }
  }
  async function status(): Promise<DesktopProviderStatus[]> {
    try { ollamaBaseUrl(); } catch { statusCache = null; }
    if (statusCache && Date.now() - statusCache.at < 4_000) return clone(statusCache.value);
    if (statusReading) return clone(await statusReading);
    statusReading = (async () => {
    const value = await Promise.all([codexStatus(), claudeStatus(), ollamaStatus()]);
    for (const provider of value) {
      const login = logins.get(provider.provider);
      if (login) {
        if (provider.authenticated && provider.authMode === 'subscription') { login.status = 'completed'; login.message = 'Native subscription sign-in verified.'; }
        provider.login = clone(login);
      }
    }
    statusCache = { at: Date.now(), value }; return value;
    })();
    try { return clone(await statusReading); } finally { statusReading = null; }
  }
  async function refreshModels() { statusCache = null; return status(); }
  async function login(provider: DesktopProvider): Promise<DesktopLogin> {
    if (provider === 'claude-code' && !claudeSubscriptionAllowed) throw new RuntimeError('Anthropic provider approval is required for Claude subscription login inside this app. Open the official Claude Code tool separately.');
    statusCache = null;
    if (provider === 'codex') invalidateCodexCatalog();
    if (provider === 'ollama') throw new RuntimeError('Local Ollama models do not use a subscription login.');
    if (provider === 'codex') {
      const rpc = await codexControl();
      const result = await rpc.request('account/login/start', { type: 'chatgpt', useHostedLoginSuccessPage: true, appBrand: 'codex' });
      const url = text(result.authUrl), id = text(result.loginId);
      if (!id || !isOfficialAuthUrl(url, 'codex')) throw new RuntimeError('Codex did not return an official sign-in link.');
      const view: DesktopLogin = { id, provider, status: 'waiting', message: 'Complete ChatGPT sign-in in your browser, then return here.', url };
      logins.set(provider, view); await options.openExternal(url); return clone(view);
    }
    const tool = command('claude-code'); if (!tool) throw new RuntimeError('Install the official Claude Code runtime first.');
    const view: DesktopLogin = { id: randomUUID(), provider, status: 'waiting', message: 'Complete the official Claude Code sign-in, then refresh this connection.' };
    logins.set(provider, view);
    if (options.openTerminal) {
      await options.openTerminal({ command: tool.command, args: [...tool.args, 'auth', 'login'], cwd: options.stateDirectory, env });
      return clone(view);
    }
    // Native CLI may finish through its browser callback. Manual authorization
    // codes remain in the native terminal; the renderer never collects them.
    const child = startProcess(tool, ['auth', 'login'], { cwd: options.stateDirectory, env });
    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffer = (buffer + chunk.toString('utf8')).slice(-16_000);
      const candidate = buffer.match(/https:\/\/[^\s<>"']+/g)?.find(value => isOfficialAuthUrl(value, 'claude-code'));
      if (candidate && !view.url) { view.url = candidate; void options.openExternal(candidate).catch(() => { view.message = 'Open the official Claude Code sign-in URL in your browser.'; }); }
      if (/paste.*code|authorization code/i.test(buffer)) view.message = 'The native Claude sign-in requires terminal input. Run claude auth login in your terminal, then refresh here.';
    });
    child.stderr.resume();
    const key = `login_${view.id}`; cancellation.set(key, () => child.kill());
    child.on('error', () => { view.status = 'failed'; view.message = 'Claude Code sign-in could not start. Run claude auth login in a terminal.'; cancellation.delete(key); });
    child.on('close', () => { cancellation.delete(key); statusCache = null; });
    const timer = setTimeout(() => { child.kill(); cancellation.delete(key); if (view.status === 'waiting') view.message = 'Complete claude auth login in a native terminal, then refresh here.'; }, 10 * 60_000); timer.unref();
    child.on('close', () => clearTimeout(timer));
    return clone(view);
  }
  async function logout(provider: DesktopProvider) {
    if (provider === 'codex') invalidateCodexCatalog();
    if (provider === 'claude-code' && !claudeSubscriptionAllowed) throw new RuntimeError('Manage Claude sign-in directly in the separate official Claude Code tool. This app does not offer Claude subscription sessions.');
    if ([...jobs.values()].some(job => job.provider === provider && job.status === 'running')) throw new RuntimeError('Finish or stop this provider’s active work before signing out.');
    if (provider === 'codex') await (await codexControl()).request('account/logout', {});
    else if (provider === 'claude-code') {
      const tool = command(provider); if (tool) { const response = await commandOutput(tool, ['auth', 'logout'], env); if (response.code !== 0) throw new RuntimeError('Native Claude Code sign-out did not complete.'); }
    }
    logins.delete(provider); statusCache = null;
  }
  async function readLines(response: Response, consume: (value: RpcRecord) => void) {
    if (!response.body) throw new RuntimeError('The local model returned no response.');
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const next = await reader.read(); if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
        if (buffer.length > 2_000_000) throw new RuntimeError('The local model returned an oversized event.');
        let index: number;
        while ((index = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1); if (line) consume(record(JSON.parse(line))); }
      }
      buffer += decoder.decode(); if (buffer.trim()) consume(record(JSON.parse(buffer)));
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }
  async function downloadModel(download: DesktopModelDownload) {
    download.status = 'downloading'; download.message = 'Downloading from the official Ollama model registry.';
    const controller = new AbortController(); cancellation.set(`download_${download.id}`, () => controller.abort());
    let completed = false;
    const progress = ollamaPullProgress();
    try {
      const tags = record(await (await ollamaJson('/api/tags', { signal: controller.signal })).json());
      if (!Array.isArray(tags.models)) throw new RuntimeError('The local model catalog could not be verified before downloading.');
      const aliases = new Set([download.model, download.model.includes(':') ? download.model : `${download.model}:latest`]);
      if (records(tags.models).some(model => aliases.has(text(model.name)) && remoteModel(model))) throw new RuntimeError('This installed tag routes to a cloud model. Choose a local model instead.');
      if (controller.signal.aborted || disposed) return;
      const response = await ollamaJson('/api/pull', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: download.model, stream: true }), signal: controller.signal }, 60_000);
      await readLines(response, event => {
        if (remoteModel(event)) throw new RuntimeError('The model download reported a cloud route. Only local models are supported here.');
        if (event.error) throw new RuntimeError('Ollama could not download this model. Check its name, connection and disk space.');
        Object.assign(download, progress(event));
        download.message = text(event.status).slice(0, 240) || download.message;
        if (event.status === 'success') completed = true;
      });
      if (!completed) throw new RuntimeError('The model download ended without completion evidence.');
      const metadata = ollamaMetadata(await (await ollamaJson('/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: download.model }), signal: controller.signal })).json());
      if (metadata.remote) throw new RuntimeError('The downloaded tag routes to a cloud model. It is not available as a local worker model.');
      if (disposed || controller.signal.aborted) return;
      if (download.total > 0) download.completed = download.total;
      download.status = 'completed'; download.message = metadata.capabilities?.includes('completion') ? 'Local model download completed. Refresh the model list.' : 'Model download completed. Its text chat compatibility is not verified, so it is excluded from worker chat.';
      statusCache = null; modelMetadata.delete(download.model);
    } catch (error) {
      if (controller.signal.aborted) { download.status = 'cancelled'; download.message = 'Download cancelled. Installed model weights and resumable partial blobs were preserved.'; }
      else { download.status = 'failed'; download.message = safeMessage(error, 'The local model download stopped before completion.'); }
    } finally { cancellation.delete(`download_${download.id}`); }
  }
  function pumpDownloads() {
    if (downloadPump || disposed) return;
    downloadPump = (async () => {
      while (downloadQueue.length && !disposed) {
        const item = downloads.get(downloadQueue.shift()!);
        if (item?.status === 'queued') await downloadModel(item);
      }
    })().finally(() => { downloadPump = null; if (downloadQueue.length && !disposed) pumpDownloads(); });
  }
  async function pullModels(models: string[]): Promise<DesktopModelDownload[]> {
    if (disposed) throw new RuntimeError('The desktop runtime is shutting down.');
    await options.beforeOllamaDownload?.();
    if (!Array.isArray(models) || !models.length || models.length > 8 || new Set(models).size !== models.length) throw new RuntimeError('Choose between one and eight distinct local models per batch.');
    // Installed namespaces may be selected for chat, but download expansion to
    // arbitrary registries is separate from this inventory/selector feature.
    if (models.some(model => typeof model !== 'string' || !localModel(model) || model.includes('/'))) throw new RuntimeError('Choose a local Ollama model tag, not a remote registry or cloud route.');
    const active = [...downloads.values()].filter(download => download.status === 'downloading' || download.status === 'queued');
    const newModels = models.filter(model => !active.some(download => download.model === model));
    if (active.length + newModels.length > 8) throw new RuntimeError('Eight model downloads are already queued or active. Wait or cancel queued downloads first.');
    const batch = models.map(model => {
      const previous = active.find(download => download.model === model); if (previous) return previous;
      const download: DesktopModelDownload = { id: randomUUID(), model, status: 'queued', completed: 0, total: 0, message: 'Queued. Models download one at a time to limit resource use.' };
      downloads.set(download.id, download); downloadQueue.push(download.id); return download;
    });
    pumpDownloads(); return clone(batch);
  }
  async function pullModel(model: string): Promise<DesktopModelDownload> { return (await pullModels([model]))[0]!; }
  async function cancelDownload(id: string) {
    const download = downloads.get(id);
    if (!download) throw new RuntimeError('The model download was not found.');
    if (download.status === 'cancelled') return;
    if (download.status === 'completed' || download.status === 'failed') throw new RuntimeError('A finished download cannot be cancelled. Installed weights were not removed.');
    download.status = 'cancelled'; download.message = 'Download cancelled. Installed model weights and resumable partial blobs were preserved.';
    const index = downloadQueue.indexOf(id); if (index >= 0) downloadQueue.splice(index, 1);
    cancellation.get(`download_${id}`)?.();
  }
  async function codexJob(job: StoredJob, input: ProviderRunInput, scope: JobScope, signal: AbortSignal) {
    const tool = command('codex'); if (!tool) throw new RuntimeError('The official Codex runtime is not installed.');
    const rpc = new CodexRpc(tool, env);
    nativeProcesses.add(rpc); void rpc.stopped.then(() => nativeProcesses.delete(rpc));
    let turnId = '', nativeThread = '', turnDone = false;
    const outputItems = new Map<string, string>();
    const nativeApprovals = new Map<string, AbortController>();
    const nativeRequestTasks = new Set<Promise<void>>();
    const abort = () => { for (const controller of nativeApprovals.values()) controller.abort(); if (turnId && nativeThread) void rpc.request('turn/interrupt', { threadId: nativeThread, turnId }, 2_000).catch(() => {}); rpc.close(); };
    signal.addEventListener('abort', abort, { once: true });
    await new Promise<void>((complete, reject) => {
      const finish = (error?: Error) => { if (turnDone) return; turnDone = true; if (error) reject(error); else complete(); };
      rpc.exits.add(code => { if (typeof code === 'number') job.processExitCode = code; if (!turnDone) finish(new RuntimeError('The Codex runtime stopped before a completed turn.')); });
      const approvalRequest = async (request: RpcRequest, requestSignal: AbortSignal) => {
        const params = request.params;
        if (params.threadId !== nativeThread) { rpc.reject(request.id); return; }
        if (request.method === 'item/commandExecution/requestApproval') {
          const cmd = typeof params.command === 'string' ? params.command : JSON.stringify(params.command ?? []);
          const allow = await ask(job, 'command', 'Codex requests a command', `${text(params.reason)}\nWorking directory: ${text(params.cwd)}`, { command: cmd }, requestSignal);
          rpc.respond(request.id, { decision: allow ? 'accept' : 'decline' });
        } else if (request.method === 'item/fileChange/requestApproval') {
          const paths = text(params.grantRoot) ? [text(params.grantRoot)] : [];
          const allow = await ask(job, 'file', 'Codex requests file changes', text(params.reason) || 'Review the native request before permitting file changes.', { paths }, requestSignal);
          rpc.respond(request.id, { decision: allow ? 'accept' : 'decline' });
        } else if (request.method === 'item/permissions/requestApproval') {
          const requested = record(params.permissions);
          const allow = await ask(job, 'tool', 'Codex requests permissions for this turn', JSON.stringify(requested, null, 2), {}, requestSignal);
          rpc.respond(request.id, { permissions: allow ? requested : {}, scope: 'turn' });
        } else {
          addObservation(job, `Unsupported native interaction was denied: ${request.method}`); rpc.reject(request.id);
        }
      };
      rpc.requests.add(request => {
        const controller = new AbortController(), id = String(request.id);
        nativeApprovals.set(id, controller);
        if (signal.aborted) controller.abort();
        const task = approvalRequest(request, controller.signal).catch(() => rpc.reject(request.id)).finally(() => { nativeApprovals.delete(id); nativeRequestTasks.delete(task); });
        nativeRequestTasks.add(task);
      });
      rpc.notifications.add((method, params) => {
        if (params.threadId && params.threadId !== nativeThread) return;
        if (method === 'serverRequest/resolved') nativeApprovals.get(String(params.requestId))?.abort();
        else if (method === 'item/agentMessage/delta') {
          const itemId = text(params.itemId); outputItems.set(itemId, (outputItems.get(itemId) ?? '') + text(params.delta));
          setOutput(job, [...outputItems.values()].join('\n\n')); checkpointStreamOutput(job);
        } else if (method === 'item/completed') {
          const item = record(params.item);
          if (item.type === 'agentMessage') { outputItems.set(text(item.id), text(item.text)); setOutput(job, [...outputItems.values()].join('\n\n')); save(); }
          else if (item.type === 'commandExecution') addObservation(job, `Native command ${text(item.status)}${typeof item.exitCode === 'number' ? `; exit code ${item.exitCode}` : ''}.`);
          else if (item.type === 'fileChange') addObservation(job, `Native file change ${text(item.status)}; ${records(item.changes).length} path(s).`);
        } else if (method === 'turn/started') turnId = text(record(params.turn).id);
        else if (method === 'turn/completed') {
          const turn = record(params.turn);
          for (const item of records(turn.items)) if (item.type === 'agentMessage') outputItems.set(text(item.id), text(item.text));
          if (outputItems.size) setOutput(job, [...outputItems.values()].join('\n\n'));
          if (turn.status === 'completed') finish();
          else finish(new RuntimeError(turn.status === 'interrupted' ? 'The native Codex turn was interrupted.' : 'The native Codex turn failed. Review its saved response and native account limits.'));
        }
      });
      void (async () => {
        await rpc.initialize();
        const account = codexAccount(await rpc.request('account/read', { refreshToken: false }));
        if (account.type !== 'chatgpt') throw new RuntimeError('Codex requires a native ChatGPT subscription sign-in. API-key fallback is disabled.');
        requireAccount(scope, account);
        const key = sessionKey('codex', scope, account);
        let config: RpcRecord;
        try { config = await codexScopedConfiguration(rpc, scope.workDirectory); }
        catch { throw new RuntimeError('Codex native integration settings could not be verified. No task prompt was sent. Refresh or review the native configuration.'); }
        const nativeOptions = { cwd: scope.workDirectory, ...(input.model !== 'default' ? { model: input.model } : {}), modelProvider: 'openai', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write', developerInstructions: input.instructions, config };
        const savedSession = state.sessions[key];
        const response = savedSession
          ? await rpc.request('thread/resume', { ...nativeOptions, threadId: savedSession, excludeTurns: true })
          : await rpc.request('thread/start', nativeOptions);
        nativeThread = text(record(response.thread).id);
        if (!nativeThread) throw new RuntimeError('Codex did not return a native conversation identity.');
        job.nativeSessionId = nativeThread; state.sessions[key] = nativeThread; save();
        const turn = await rpc.request('turn/start', { threadId: nativeThread, input: [{ type: 'text', text: prompt(input, !!savedSession) }], ...(input.model !== 'default' ? { model: input.model } : {}) });
        turnId = text(record(turn.turn).id);
      })().catch(finish);
    }).finally(async () => {
      signal.removeEventListener('abort', abort);
      for (const controller of nativeApprovals.values()) controller.abort();
      rpc.close();
      // close() requests child termination. Only the child's close event is
      // confirmation that the owned process and its stdio have stopped.
      await Promise.all([rpc.stopped, ...nativeRequestTasks]);
    });
    if (signal.aborted) throw new RuntimeError('The local Codex turn was stopped.');
    update(job, 'completed');
  }
  async function claudeJob(job: StoredJob, input: ProviderRunInput, scope: JobScope, controller: AbortController) {
    const auth = await claudeAuth(); if (!auth.ready) throw new RuntimeError(auth.message);
    if (controller.signal.aborted) throw new RuntimeError('The local Claude turn was stopped.');
    const factory = await claudeFactory();
    const queryController = new AbortController();
    const stopQuery = () => queryController.abort();
    controller.signal.addEventListener('abort', stopQuery, { once: true });
    const settings = claudeOptions(scope.workDirectory, queryController);
    settings.systemPrompt.append = input.instructions;
    if (input.model !== 'default') settings.model = input.model;
    settings.canUseTool = async (name, toolInput, context) => {
      const cmd = typeof toolInput.command === 'string' ? toolInput.command : undefined;
      const path = text(toolInput.file_path) || text(toolInput.path) || context.blockedPath;
      const allow = await ask(job, cmd ? 'command' : path ? 'file' : 'tool', context.title || context.displayName || `Claude Code requests ${name}`, context.description || JSON.stringify(toolInput, null, 2), { ...(cmd ? { command: cmd } : {}), ...(path ? { paths: [path] } : {}) }, context.signal);
      return allow ? { behavior: 'allow', updatedInput: toolInput, toolUseID: context.toolUseID } : { behavior: 'deny', message: 'The desktop owner did not permit this native request.', interrupt: false, toolUseID: context.toolUseID };
    };
    // Inspect the exact process account before supplying a prompt or a native
    // session. A connection cannot silently inherit another account's history.
    const gate = promptGate();
    const probeController = new AbortController();
    const stopProbe = () => probeController.abort();
    controller.signal.addEventListener('abort', stopProbe, { once: true });
    const probe = factory({ prompt: gate.iterable, options: claudeOptions(scope.workDirectory, probeController) });
    let account: RpcRecord;
    try {
      account = record(await bounded(probe.accountInfo(), 'Claude Code did not verify its native account in time.'));
      if (!claudeSubscription(account)) throw new RuntimeError('Claude Code selected an API or external provider. Subscription fallback is disabled.');
      requireAccount(scope, account);
    } finally { controller.signal.removeEventListener('abort', stopProbe); probeController.abort(); probe.close(); claudeProcesses.delete(probe); gate.cancel(); }
    if (controller.signal.aborted) throw new RuntimeError('The local Claude turn was stopped.');
    const key = sessionKey('claude-code', scope, account), session = state.sessions[key];
    if (session) settings.resume = session;
    const runGate = promptGate(prompt(input, !!session));
    const query = factory({ prompt: runGate.iterable, options: settings });
    let terminal = false;
    try {
      const activeAccount = record(await bounded(query.accountInfo(), 'Claude Code did not verify its native account in time.'));
      if (!claudeSubscription(activeAccount)) throw new RuntimeError('Claude Code selected an API or external provider. Subscription fallback is disabled.');
      requireAccount({ ...scope, expectedAccount: accountIdentity(account) }, activeAccount);
      runGate.release();
      for await (const raw of query) {
        const message = record(raw);
        const nativeId = text(message.session_id);
        if (nativeId && (job.nativeSessionId !== nativeId || state.sessions[key] !== nativeId)) { job.nativeSessionId = nativeId; state.sessions[key] = nativeId; save(); }
        if (message.type === 'stream_event') {
          const delta = record(record(message.event).delta);
          if (delta.type === 'text_delta') { setOutput(job, job.output + text(delta.text), true); checkpointStreamOutput(job); }
        } else if (message.type === 'assistant') {
          const content = records(record(message.message).content).filter(block => block.type === 'text').map(block => text(block.text)).join('\n');
          if (content) { setOutput(job, content); save(); }
        } else if (message.type === 'result') {
          terminal = true;
          if (typeof message.result === 'string') setOutput(job, message.result);
          if (message.subtype !== 'success' || message.is_error === true) throw new RuntimeError('Claude Code could not complete the turn. Review its saved response, native permissions and subscription limits.');
          addObservation(job, 'The official Claude Code runtime returned a successful turn result. This is not independent verification of every task outcome.');
        }
      }
      if (!terminal) throw new RuntimeError('Claude Code ended without a completed turn result.');
      if (controller.signal.aborted) throw new RuntimeError('The local Claude turn was stopped.');
      update(job, 'completed');
    } finally { controller.signal.removeEventListener('abort', stopQuery); query.close(); claudeProcesses.delete(query); runGate.cancel(); }
  }
  async function ollamaWorkspaceJob(job: StoredJob, input: ProviderRunInput, scope: JobScope, controller: AbortController, modelInfo: OllamaModelMetadata, initialBudget: ReturnType<typeof ollamaContextBudget>) {
    if (!modelInfo.capabilities?.includes('tools')) throw new RuntimeError('This installed model does not report tool support. Select an installed tool-capable model for a build workflow; ordinary chat remains available. No prompt was sent.');
    const instructions = `${input.instructions}\n\nActual capabilities of this local build workflow: use only the provided list_files, read_file, write_file and check_html tools in this worker workspace. There is no shell, package installer, repository checkout or machine runner. A file change and browser check need their own owner permission; denial stops the workflow. Build complete standalone HTML in index.html. Repair actual failed checks and recheck within the existing budget before handing off; if blocked or the budget is exhausted, state that accurately. Do not claim checks passed unless the tool returned that exact evidence. A completed response does not mean owner acceptance. Finish with a brief factual handoff of at most six sentences covering the artifact, actual checks, remaining limitations and required owner review. Do not repeat artifact source or raw tool history in the handoff.`;
    const messages: RpcRecord[] = [{ role: 'system', content: instructions }, ...input.messages];
    const tools = createWorkspaceTools({
      directory: scope.workDirectory, signal: controller.signal,
      authorize: request => ask(job, 'file', request.title, request.description, { paths: request.paths, fullWorkspaceChange: true }, controller.signal),
      ...(options.browserCheck ? { browserCheck: options.browserCheck } : {}),
    });
    let toolCount = 0, budget = initialBudget;
    const endpoint = ollamaBaseUrl();
    addObservation(job, 'Explicit local build workflow: allowlisted workspace tools attached. File changes and executable browser checks retain separate one-time owner decisions; no shell or network tool is attached.');
    for (let turn = 0; turn < 12; turn++) {
      if (controller.signal.aborted || job.status !== 'running') throw new RuntimeError('The local build workflow was stopped.');
      if (ollamaBaseUrl() !== endpoint) throw new RuntimeError('The local model endpoint changed during this build. Saved files were preserved; reconnect before continuing.');
      if (turn > 0) {
        const rawCurrent = record(await (await ollamaJson('/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: input.model }), signal: controller.signal })).json());
        const current = ollamaMetadata(rawCurrent);
        if (current.remote || !current.capabilities?.includes('completion') || !current.capabilities.includes('tools')) throw new RuntimeError('The selected model no longer has verified local completion and tool support. Saved files were preserved; refresh models before continuing.');
        budget = ollamaContextBudget(rawCurrent, true);
      }
      const { contextTokens, byteBudget, reportedContext } = budget;
      const serializedBytes = Buffer.byteLength(JSON.stringify({ messages, tools: workspaceToolDefinitions }));
      addObservation(job, `Local build context turn ${turn + 1}: requested ${contextTokens} tokens; model-reported limit ${reportedContext ?? 'unknown'}. Complete serialized messages/tools: ${serializedBytes} UTF-8 bytes; application cap ${byteBudget} bytes. Full history retained; tokenization and RAM use depend on the model.`);
      if (serializedBytes > byteBudget) throw new RuntimeError('The complete build workflow context exceeds this model’s supported context budget. Saved files and check evidence were preserved; shorten the task or select a model with more context.');
      const response = await ollamaJson('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ model: input.model, stream: true, options: { num_ctx: contextTokens }, ...ollamaThinking(modelInfo), messages, tools: workspaceToolDefinitions }) });
      const calls: RpcRecord[] = [];
      const indexedCalls = new Map<number, RpcRecord>();
      let content = '', done = false, tokenLimit = false, receivedBytes = 0;
      await readLines(response, event => {
        if (controller.signal.aborted || job.status !== 'running') throw new RuntimeError('The local build workflow was stopped.');
        if (done) throw new RuntimeError('The local model emitted data after its completion event.');
        if (remoteModel(event)) throw new RuntimeError('Ollama reported remote execution. This desktop lane only accepts local models.');
        if (event.error) throw new RuntimeError('The local model could not complete its build response. Check model availability and computer resources.');
        receivedBytes += Buffer.byteLength(JSON.stringify(event));
        if (receivedBytes > 300_000) throw new RuntimeError('The local build response exceeded its bounded event budget. Saved files were preserved.');
        const message = record(event.message);
        content += text(message.content);
        if (Buffer.byteLength(content) > 80_000) throw new RuntimeError('The local build response exceeded its saved-output budget. Saved files were preserved.');
        for (const value of records(message.tool_calls)) {
          const operation = record(value.function);
          const index = value.index ?? operation.index;
          if (index !== undefined) {
            if (!Number.isSafeInteger(index) || Number(index) < 0 || Number(index) >= 40) throw new RuntimeError('The local model returned an invalid tool-call index.');
            if (indexedCalls.has(Number(index))) throw new RuntimeError('The local model repeated a tool-call index. No ambiguous operation was executed.');
            indexedCalls.set(Number(index), value);
          }
          calls.push(value);
          if (calls.length + toolCount > 40) throw new RuntimeError('The local build workflow reached its tool-operation budget. Saved files and checks were preserved.');
        }
        if (event.done === true) { done = true; tokenLimit = event.done_reason === 'length'; }
      });
      if (!done) throw new RuntimeError('The local model stream ended without completion evidence. No proposed tools from that response were executed.');
      if (tokenLimit) { setOutput(job, content); job.error = OUTPUT_TOKEN_LIMIT_WARNING; save(); throw new RuntimeError('The local model reached its output token limit. No incomplete proposed tools were executed; saved files were preserved.'); }
      if (!calls.length) {
        if (!content.trim()) throw new RuntimeError('The local model completed without a visible answer or tool request.');
        setOutput(job, content);
        addObservation(job, 'The local tool-capable model completed its response. Only the separately recorded, source-bound tool evidence establishes which file/browser checks actually ran.');
        update(job, 'completed'); return;
      }
      // Preserve the complete native assistant/tool messages for the next turn;
      // dropping earlier constraints to fit would silently change the owner task.
      messages.push({ role: 'assistant', content, tool_calls: calls });
      for (const call of calls) {
        if (controller.signal.aborted || job.status !== 'running') throw new RuntimeError('The local build workflow was stopped.');
        const operation = record(call.function), name = text(operation.name);
        if (!workspaceToolDefinitions.some(definition => definition.function.name === name)) throw new RuntimeError('The local model requested an unavailable workspace tool. No operation was executed.');
        let args: unknown = operation.arguments;
        if (typeof args === 'string') {
          if (Buffer.byteLength(args) > 110_000) throw new RuntimeError('The local model returned oversized workspace tool arguments.');
          try { args = JSON.parse(args); } catch { throw new RuntimeError('The local model returned invalid workspace tool arguments. No operation was executed.'); }
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new RuntimeError('The local model returned invalid workspace tool arguments. No operation was executed.');
        if (Buffer.byteLength(JSON.stringify(args)) > 110_000) throw new RuntimeError('The local model returned oversized workspace tool arguments.');
        toolCount++;
        const outcome = await tools.execute(name, args);
        if (outcome.evidence) { job.toolEvidence ??= []; job.toolEvidence.push(outcome.evidence); }
        if (outcome.artifact) {
          job.artifacts ??= [];
          job.artifacts = job.artifacts.filter(artifact => artifact.path !== outcome.artifact!.path);
          job.artifacts.push(outcome.artifact);
          while (job.artifacts.length > 10 || Buffer.byteLength(JSON.stringify(job.artifacts)) > 300_000) job.artifacts.shift();
        }
        save();
        if (controller.signal.aborted || job.status !== 'running') throw new RuntimeError('The local build workflow was stopped.');
        if (outcome.evidence?.status === 'denied' || outcome.error && /denied|cancel|abort/i.test(outcome.error.code)) throw new RuntimeError('The owner denied or stopped a workspace operation. Review the pending task before starting another attempt.');
        messages.push({ role: 'tool', tool_name: name, content: JSON.stringify({ ok: outcome.ok, ...(outcome.data === undefined ? {} : { data: outcome.data }), ...(outcome.error ? { error: outcome.error } : {}), ...(outcome.evidence ? { evidence: outcome.evidence } : {}) }) });
      }
    }
    throw new RuntimeError('The local build workflow reached its twelve-turn limit. Saved files and check evidence were preserved for review.');
  }
  async function ollamaJob(job: StoredJob, input: ProviderRunInput, scope: JobScope, controller: AbortController) {
    if (!localModel(input.model)) throw new RuntimeError('Choose a downloaded local Ollama model, not a cloud model.');
    const catalog = await ollamaStatus();
    if (!catalog.models.includes(input.model)) throw new RuntimeError('Download and select this model on the local Ollama service first.');
    const rawModelInfo = record(await (await ollamaJson('/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: input.model }), signal: controller.signal })).json());
    const modelInfo = ollamaMetadata(rawModelInfo);
    if (modelInfo.remote) throw new RuntimeError('This Ollama model is routed to a cloud service. Select a model stored and executed locally.');
    if (!modelInfo.capabilities?.includes('completion')) throw new RuntimeError('This model does not have verified local text completion support. Choose a supported chat model or update Ollama.');
    const budget = ollamaContextBudget(rawModelInfo, !!scope.workspaceTools), { contextTokens, byteBudget } = budget;
    const inputBytes = new TextEncoder().encode([input.instructions, ...input.messages.map(message => message.content)].join('\n\n')).length;
    if (inputBytes > byteBudget) throw new RuntimeError('The complete request exceeds this local model’s supported context budget. Shorten the task or shared context, or choose a model with a larger context. No prompt was sent.');
    if (scope.workspaceTools) return ollamaWorkspaceJob(job, input, scope, controller, modelInfo, budget);
    addObservation(job, `Local text context: requested ${contextTokens} tokens; ${inputBytes} UTF-8 input bytes within a ${byteBudget}-byte budget. Tokenization and memory use depend on the model; no browser, machine or repository tools are attached.`);
    const response = await ollamaJson('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ model: input.model, stream: true, options: { num_ctx: contextTokens }, ...ollamaThinking(modelInfo), messages: [{ role: 'system', content: input.instructions }, ...input.messages] }) });
    let done = false, tokenLimit = false;
    await readLines(response, event => {
      if (remoteModel(event)) throw new RuntimeError('Ollama reported remote execution. This desktop lane only accepts local models.');
      if (event.error) throw new RuntimeError('The local model could not complete its response. Check its availability and computer resources.');
      setOutput(job, job.output + text(record(event.message).content), true);
      if (event.done === true) { done = true; tokenLimit = event.done_reason === 'length'; }
      checkpointStreamOutput(job);
    });
    if (!done) throw new RuntimeError('The local model stream ended without completion evidence.');
    if (!job.output.trim()) throw new RuntimeError('The local model completed without a visible answer. Try another chat model or simplify the request.');
    if (controller.signal.aborted) throw new RuntimeError('The local model turn was stopped.');
    if (tokenLimit) job.error = OUTPUT_TOKEN_LIMIT_WARNING;
    addObservation(job, 'The local Ollama service returned a completed response; no machine tools were executed by this adapter.'); update(job, 'completed');
  }
  async function start(input: ProviderRunInput, scope: JobScope): Promise<ProviderRunResult> {
    if (disposed) throw new RuntimeError('The desktop runtime is shutting down.');
    const provider = nativeProvider(input);
    if (provider === 'ollama') await options.beforeOllamaStart?.();
    if (provider === 'claude-code' && !claudeSubscriptionAllowed) throw new RuntimeError('Anthropic provider approval is required to run Claude subscription workers inside this app. No task was started.');
    if (!uuid.test(input.requestId) || !uuid.test(scope.projectId) || !uuid.test(scope.workerId) || !isAbsolute(scope.workDirectory) || !isNativeModelIdentifier(input.model)) throw new RuntimeError('The desktop run scope or model is invalid.');
    const id = `desktop_${input.requestId}`;
    const previous = jobs.get(id);
    if (previous) {
      if (previous.provider !== provider || previous.projectId !== scope.projectId || previous.workerId !== scope.workerId || previous.workDirectory !== resolve(scope.workDirectory) || !!previous.workspaceTools !== !!scope.workspaceTools) throw new RuntimeError('This local request identity is already bound to another worker or execution mode.');
      return result(previous);
    }
    if ([...jobs.values()].some(job => job.projectId === scope.projectId && job.workerId === scope.workerId && (job.status === 'running' || completions.has(job.id)))) throw new RuntimeError('This worker already has an active native run or is still stopping one.');
    if ([...jobs.values()].filter(job => job.status === 'running' || completions.has(job.id)).length >= 4) throw new RuntimeError('Four local runs are active or still stopping. Wait for one to finish.');
    mkdirSync(scope.workDirectory, { recursive: true, mode: 0o700 });
    const job: StoredJob = { id, requestId: input.requestId, provider, projectId: scope.projectId, workerId: scope.workerId, workDirectory: resolve(scope.workDirectory), status: 'running', output: '', error: null, observations: [], ...(scope.workspaceTools ? { workspaceTools: true, toolEvidence: [], artifacts: [] } : {}), createdAt: new Date().toISOString() };
    jobs.set(id, job);
    try { save(); }
    catch { jobs.delete(id); throw new RuntimeError(persistenceFailureMessage); }
    const controller = new AbortController();
    const stop = () => controller.abort(); cancellation.set(id, stop);
    const timer = setTimeout(stop, options.runTimeoutMs ?? 20 * 60_000); timer.unref();
    let complete = () => {};
    const completion = new Promise<void>(done => { complete = done; });
    completions.set(id, completion);
    void (async () => {
      try {
        if (provider === 'codex') await codexJob(job, input, scope, controller.signal);
        else if (provider === 'claude-code') await claudeJob(job, input, scope, controller);
        else await ollamaJob(job, input, scope, controller);
      } catch (error) {
        update(job, controller.signal.aborted ? 'cancelled' : 'failed', controller.signal.aborted ? 'The local run was stopped or reached its time limit.' : safeMessage(error, 'The local runtime could not complete this request. Check its native sign-in, permissions and model availability.'));
      } finally { clearTimeout(timer); cancellation.delete(id); completions.delete(id); complete(); }
    })().catch(() => {
      // A persistent write failure can also reject the error-state write in the
      // catch above. Observe it without recursively writing to the broken disk.
      if (job.status !== 'cancelled') job.status = 'failed';
      job.error = persistenceFailureMessage;
    });
    return result(job);
  }
  return {
    status, refreshModels, login, logout, pullModel, pullModels, cancelDownload,
    async openOfficialTool(provider) {
      if (disposed) throw new RuntimeError('The desktop runtime is shutting down.');
      if (provider !== 'claude-code') throw new RuntimeError('Only the separate official Claude Code tool is supported.');
      const tool = command(provider);
      if (!tool || tool.args.length) throw new RuntimeError('The official native Claude Code executable is unavailable. Install the official tool and try again.');
      if (!options.openTerminal) throw new RuntimeError('A native terminal is unavailable. Open the official Claude Code application yourself.');
      const standalone = join(options.stateDirectory, 'official-claude');
      mkdirSync(standalone, { recursive: true, mode: 0o700 });
      // Do not inherit Office workspaces or erase files the user created in a
      // previous official-tool session. Every launch starts in an empty folder.
      const cwd = readdirSync(standalone).length ? join(standalone, randomUUID()) : standalone;
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      await options.openTerminal({ command: tool.command, args: [], cwd, env });
    },
    downloads: () => clone([...downloads.values()]),
    permissions: () => clone([...pending.values()].map(item => item.view)),
    async decidePermission(id, decision) { if (!['allow-once', 'deny'].includes(decision)) throw new RuntimeError('Choose allow-once or deny.'); const permission = pending.get(id); if (!permission) throw new RuntimeError('This native request is no longer waiting.'); permission.answer(decision === 'allow-once'); },
    start,
    async poll(input) { const job = jobs.get(input.providerSessionId); if (!job) throw new RuntimeError('The local runtime session was not found.'); const expected = job.provider === 'codex' ? 'desktop-codex' : job.provider === 'claude-code' ? 'desktop-claude' : 'ollama'; if (input.runtime !== expected) throw new RuntimeError('The local session belongs to another runtime.'); return result(job); },
    jobInfo(id) { const job = jobs.get(id); if (!job) return undefined; const { provider, projectId, workerId, workDirectory, observations, nativeSessionId, processExitCode, workspaceTools, toolEvidence, artifacts } = job; return clone({ id, provider, projectId, workerId, workDirectory, observations, ...(nativeSessionId ? { nativeSessionId } : {}), ...(processExitCode === undefined ? {} : { processExitCode }), ...(workspaceTools ? { workspaceTools, toolEvidence, artifacts } : {}) }); },
    async cancelJob(id) {
      const job = jobs.get(id); if (!job) throw new RuntimeError('The local runtime session was not found.');
      const completion = completions.get(id);
      if (job.status !== 'running' && job.status !== 'cancelled' && !completion) throw new RuntimeError('This local run has already finished.');
      let persistenceFailed = false;
      try { if (job.status === 'running') update(job, 'cancelled', 'The owner stopped this local run. Saved files and recorded checks were preserved.'); }
      catch { persistenceFailed = true; job.error = persistenceFailureMessage; }
      finally { cancellation.get(id)?.(); }
      if (completion) await bounded(completion, 'The local run was asked to stop, but its teardown is not confirmed. This worker and its operational slot remain busy until the owned work ends.', options.stopTimeoutMs ?? 2_000);
      if (persistenceFailed) throw new RuntimeError(persistenceFailureMessage);
    },
    isJobActive(id) { return completions.has(id) || jobs.get(id)?.status === 'running'; },
    hasActiveWork() { return completions.size > 0 || downloadPump !== null || [...jobs.values()].some(job => job.status === 'running') || [...downloads.values()].some(download => download.status === 'queued' || download.status === 'downloading'); },
    async dispose() {
      if (disposed) return; disposed = true;
      let persistenceFailed = false;
      for (const permission of pending.values()) { try { permission.answer(false); } catch { persistenceFailed = true; } }
      pending.clear(); for (const cancel of cancellation.values()) cancel(); cancellation.clear();
      downloadQueue.length = 0;
      for (const download of downloads.values()) if (download.status === 'queued' || download.status === 'downloading') { download.status = 'cancelled'; download.message = 'The desktop app closed. Installed weights and partial blobs were preserved.'; }
      const shutdownJobs = [...jobs.values()].filter(job => job.status === 'running' || completions.has(job.id));
      for (const job of shutdownJobs) if (job.status === 'running') { job.status = 'cancelled'; job.error = 'The desktop app closed before this run completed.'; }
      try { save(); } catch { persistenceFailed = true; for (const job of shutdownJobs) if (job.status === 'cancelled') job.error = persistenceFailureMessage; }
      const processes = [...nativeProcesses]; for (const rpc of processes) rpc.close();
      for (const query of claudeProcesses) query.close(); claudeProcesses.clear(); control = null;
      let unconfirmed = false;
      await bounded(Promise.all([...completions.values(), ...processes.map(rpc => rpc.stopped)]), 'The owned local work did not stop in time.', options.stopTimeoutMs ?? 2_000).catch(() => { unconfirmed = true; });
      if (downloadPump) await bounded(downloadPump, 'The model download did not stop in time.', 2_000).catch(() => {});
      if (unconfirmed) {
        for (const id of completions.keys()) { const job = jobs.get(id); if (job) job.error = 'The app requested shutdown, but this local run’s teardown was not confirmed. Review the saved run before continuing after restart.'; }
        try { save(); } catch { persistenceFailed = true; }
        throw new RuntimeError(persistenceFailed ? 'The owned local work has not confirmed shutdown, and its recent state could not be saved. Review disk space and the saved run before restarting.' : 'The owned local work has not confirmed shutdown. Its operational state was preserved.');
      }
      if (persistenceFailed) throw new RuntimeError(persistenceFailureMessage);
    },
  };
}
