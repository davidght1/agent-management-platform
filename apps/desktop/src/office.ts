import { mkdir, lstat, realpath, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, relative, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Connection, DesktopProvider, DesktopStatus, Provider, Run, Runtime } from '@amp/office-contracts';
import { localModelCatalog, localModelPacks, localModelCatalogUpdatedAt } from '@amp/office-contracts';
import { createApp } from '../../office-api/src/app.js';
import { encryptSecret } from '../../office-api/src/secrets.js';
import { connectionFromRow, identifier, OfficeStore, stamp, runFromRow } from '../../office-api/src/store.js';
import { beginRun, providerDependencies, synchronizeProject, type ProviderDependencies } from '../../office-api/src/runs.js';
import { TEXT_ONLY_DELIVERY_POLICY } from '../../office-api/src/delivery-workflow.js';
import { isDesktopRuntime, ProviderError, type ProviderPollInput, type ProviderRunInput } from '../../office-api/src/providers/index.js';
import { ApiFault, type OfficeEnv } from '../../office-api/src/types.js';
import type { DesktopRuntimes } from './runtimes.js';
import { boundedNativeCatalog } from './runtimes/model-catalog.js';
import { createDesktopHardwareReader } from './hardware.js';
import { MaintenanceError, type DesktopMaintenance } from './maintenance.js';
import { createDesktopWorkflows, DesktopWorkflowError } from './workflows.js';
import { createDesktopTaskDefinitionRevisions } from './task-definition-revisions.js';

const backendSchema = z.enum(['codex', 'claude-code', 'ollama']);
const backendRequest = z.object({ provider: backendSchema }).strict();
const modelTag = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/);
const trackedTag = modelTag.refine(model => localModelCatalog.some(entry => entry.tag === model));
const localHandle = /^desktop-connection:(codex|claude-code|ollama):([a-f0-9-]{36})$/;
const providerFor: Record<DesktopProvider, Provider> = { codex: 'openai', 'claude-code': 'anthropic', ollama: 'ollama' };
const runtimeFor: Record<DesktopProvider, Runtime> = { codex: 'desktop-codex', 'claude-code': 'desktop-claude', ollama: 'ollama' };
const nameFor: Record<DesktopProvider, string> = { codex: 'Codex · signed in on this computer', 'claude-code': 'Claude Code · signed in on this computer', ollama: 'Ollama · local models' };
const providerApprovalMessage = 'Anthropic has not approved this product to use Claude subscriptions through the SDK. Native CLI sign-in or an office owner approval cannot unlock this integration. Open the separate official Claude Code tool, or use an API-key connection.';

export interface DesktopOfficeOptions {
  database: { db: D1Database; sqlite: DatabaseSync };
  encryptionKey: string;
  userId: string;
  userName?: string;
  dataDirectory: string;
  version: string;
  platform: string;
  runtimes: DesktopRuntimes;
  maintenance?: DesktopMaintenance;
  portableBackup?: {
    export(passphrase: string): Promise<{ cancelled?: boolean; path?: string }>;
    restore(passphrase: string): Promise<{ cancelled?: boolean; path?: string }>;
  };
}

async function jsonBody<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new ApiFault(400, 'invalid_request', 'Send a JSON request.');
  const text = await request.text();
  if (Buffer.byteLength(text) > 400_000) throw new ApiFault(413, 'request_too_large', 'The request is too large.');
  let input: unknown;
  try { input = JSON.parse(text); } catch { throw new ApiFault(400, 'invalid_request', 'Send valid JSON.'); }
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ApiFault(400, 'invalid_request', 'Check the required desktop setup fields.');
  return parsed.data;
}

function response(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

/** The Electron host authenticates the loopback capability before calling this factory. */
export function createDesktopOffice(options: DesktopOfficeOptions) {
  const { database, runtimes } = options;
  const hardware = createDesktopHardwareReader(options.dataDirectory);
  const store = new OfficeStore(database.db, options.userId);
  const definitionRevisions = createDesktopTaskDefinitionRevisions({ sqlite: database.sqlite, ownerId: options.userId });
  const env: OfficeEnv = { DB: database.db, OFFICE_ENCRYPTION_KEY: options.encryptionKey, DESKTOP_MODE: true };
  let dataTransferActive = false;
  let disposed = false;
  const providerStates = async (refresh = false) => (await (refresh ? runtimes.refreshModels() : runtimes.status())).map(state => {
    const catalog = boundedNativeCatalog(state.models, state.modelDescriptors, state.modelCatalog);
    return { ...state, models: catalog.models, modelDescriptors: catalog.modelDescriptors, ...(catalog.modelCatalog ? { modelCatalog: catalog.modelCatalog } : {}) };
  });
  database.sqlite.exec(`CREATE TABLE IF NOT EXISTS desktop_connections (
    id TEXT PRIMARY KEY REFERENCES provider_connections(id) ON DELETE CASCADE,
    backend TEXT NOT NULL CHECK(backend IN ('codex','claude-code','ollama')),
    created_at TEXT NOT NULL,
    account TEXT,
    generation INTEGER NOT NULL DEFAULT 0
  ); CREATE UNIQUE INDEX IF NOT EXISTS desktop_connections_backend_unique ON desktop_connections(backend);`);
  if (!database.sqlite.prepare('PRAGMA table_info(desktop_connections)').all().some(row => row.name === 'account')) database.sqlite.exec('ALTER TABLE desktop_connections ADD COLUMN account TEXT');
  if (!database.sqlite.prepare('PRAGMA table_info(desktop_connections)').all().some(row => row.name === 'generation')) database.sqlite.exec('ALTER TABLE desktop_connections ADD COLUMN generation INTEGER NOT NULL DEFAULT 0');
  database.sqlite.exec(`CREATE TABLE IF NOT EXISTS desktop_approval_bindings (
    approval_id TEXT PRIMARY KEY REFERENCES approvals(id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    account TEXT
  );`);

  async function boundHandle(handle: string, expectedProvider: Provider, expectedRuntime: Runtime, requireConnected = true) {
    const match = localHandle.exec(handle);
    if (!match) throw new ProviderError('desktop_connection_required', 'Choose a native desktop connection for this runtime.', 400);
    const backend = match[1] as DesktopProvider;
    const row = await store.first(`SELECT d.id,d.backend,d.account,d.generation,c.status FROM desktop_connections d JOIN provider_connections c ON c.id=d.id WHERE d.id=? AND c.owner_id=?`, [match[2], options.userId]);
    if (!row || row.backend !== backend || expectedProvider !== providerFor[backend] || expectedRuntime !== runtimeFor[backend]) throw new ProviderError('desktop_connection_mismatch', 'This local connection does not match the worker runtime. Reconnect the tool and select its native runtime.', 400);
    if (requireConnected) {
      const current = (await providerStates()).find(state => state.provider === backend);
      if (current?.requiresProviderApproval) {
        await invalidateNativeApprovals(backend);
        throw new ProviderError('provider_approval_required', providerApprovalMessage, 409);
      }
      if (row.status !== 'connected') throw new ProviderError('desktop_sign_in_required', 'Reconnect this native tool before starting work.', 400);
      if (!current?.installed || !current.authenticated || current.status !== 'ready' || current.authMode !== (backend === 'ollama' ? 'local' : 'subscription')) {
        await invalidateNativeApprovals(backend);
        throw new ProviderError('desktop_sign_in_required', 'Sign in to this native tool and refresh before starting work.', 400);
      }
      if ((row.account || current.account) && row.account !== current.account) {
        await invalidateNativeApprovals(backend);
        throw new ProviderError('desktop_account_changed', 'The native tool is signed in to a different account. Reconnect it and review the task again.', 400);
      }
    }
    return { backend, connectionId: String(row.id), generation: Number(row.generation), ...(row.account ? { account: String(row.account) } : {}) };
  }

  async function workDirectory(projectId: string, workerId: string) {
    const uuid = z.string().uuid(); uuid.parse(projectId); uuid.parse(workerId);
    const base = await realpath(options.dataDirectory);
    let directory = base;
    for (const part of ['workspaces', projectId, workerId]) {
      directory = join(directory, part);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const stat = await lstat(directory);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new ProviderError('workspace_unavailable', 'This worker workspace is not a private directory.', 400);
      const actual = await realpath(directory), path = relative(base, actual);
      if (path === '..' || path.startsWith('..' + sep) || resolve(actual) === base) throw new ProviderError('workspace_unavailable', 'This worker workspace is outside the app data directory.', 400);
    }
    // Explicitly uploaded project files may be seeded once. Never overwrite a
    // worker's edits or follow a symlink supplied by another local process.
    const files = await store.all('SELECT f.name,f.content FROM files f JOIN projects p ON p.id=f.project_id WHERE f.project_id=? AND p.owner_id=? ORDER BY f.created_at LIMIT 20', [projectId, options.userId]);
    for (const file of files) {
      const name = String(file.name);
      if (!name || /[\\/:*?"<>|]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) || [...name].some(character => character.charCodeAt(0) < 32)) continue;
      try { await writeFile(join(directory, name), String(file.content), { flag: 'wx', mode: 0o600 }); }
      catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error; }
    }
    return directory;
  }

  const nativeDependencies: ProviderDependencies = {
    async verify(provider, apiKey) {
      if (apiKey.startsWith('desktop-connection:') || provider === 'ollama') throw new ProviderError('desktop_connection_required', 'Connect native tools through the desktop setup.', 400);
      return providerDependencies.verify(provider, apiKey);
    },
    async managerContext(projectId) {
      await store.project(projectId);
      const entries = await workflows.list(projectId);
      const permissions = [];
      for (const permission of runtimes.permissions()) {
        const job = runtimes.jobInfo(permission.jobId);
        if (!job || job.projectId !== projectId) continue;
        const owned = await store.first("SELECT r.id FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.project_id=? AND r.worker_id=? AND r.provider_session_id=? AND p.owner_id=? AND r.status IN ('starting','running')", [projectId, job.workerId, job.id, options.userId]);
        if (owned) permissions.push({ permissionId: permission.id, jobId: job.id, workerId: job.workerId, kind: permission.kind, title: permission.title.slice(0, 160), decisionRequired: 'Owner must allow once or deny the exact displayed tool action.' });
      }
      const count = await store.first('SELECT count(*) AS count FROM desktop_workflows WHERE project_id=? AND owner_id=?', [projectId, options.userId]);
      return { desktopWorkflowCount: Number(count?.count ?? 0), pendingLocalToolCount: permissions.length, pendingLocalToolsExcerptFirst12: permissions.slice(0, 12), desktopWorkflowsExcerptFirst12: entries.slice(0, 12).map(item => ({ workflowId: item.id, workerId: item.workerId, taskId: item.taskId, status: item.status, attempt: item.attempt, maxAttempts: item.maxAttempts, runId: item.runId, approvalId: item.approvalId, stopPending: item.stopPending, lastCheck: item.checks.at(-1) ? { passed: item.checks.at(-1)!.passed, scope: item.checks.at(-1)!.scope } : null, reviewPolicy: 'Task done records response completion only. A failed, blocked or interrupted workflow is not a completed build. Checks cover their recorded scope; ready_for_review still needs owner review.' })) };
    },
    async start(input: ProviderRunInput) {
      if (dataTransferActive) throw new ProviderError('workspace_transfer_active', 'A workspace backup or restore dialog is open. Finish it before starting more work.', 409);
      if (input.runtime === 'ollama' && options.maintenance?.applying()) throw new ProviderError('maintenance_in_progress', 'Local Ollama maintenance is applying an update. Wait for it to finish before starting local model work.', 409);
      if (!isDesktopRuntime(input.runtime)) {
        if (input.apiKey.startsWith('desktop-connection:') || input.provider === 'ollama') throw new ProviderError('desktop_runtime_required', 'Use this connection with its native desktop runtime.', 400);
        return providerDependencies.start(input);
      }
      const binding = await boundHandle(input.apiKey, input.provider, input.runtime);
      const available = (await providerStates()).find(state => state.provider === binding.backend)?.models ?? [];
      if (!available.includes(input.model)) throw new ProviderError('desktop_model_unavailable', 'Refresh this tool’s models and choose an available model before starting work.', 400);
      const run = await store.first('SELECT r.project_id,r.worker_id,r.task_id,r.request_id,t.requires_approval FROM runs r JOIN projects p ON p.id=r.project_id LEFT JOIN tasks t ON t.id=r.task_id AND t.project_id=r.project_id WHERE r.id=? AND r.connection_id=? AND r.provider=? AND r.runtime=? AND p.owner_id=?', [input.requestId, binding.connectionId, input.provider, input.runtime, options.userId]);
      if (!run) throw new ProviderError('desktop_run_not_found', 'The local worker request is no longer available.', 400);
      if (run.task_id && Number(run.requires_approval)) {
        const approval = await store.first(`SELECT b.connection_id,b.generation,b.account FROM approvals a JOIN projects p ON p.id=a.project_id LEFT JOIN desktop_approval_bindings b ON b.approval_id=a.id WHERE a.consumed_run_id=? AND a.status='approved' AND p.owner_id=?`, [input.requestId, options.userId]);
        if (!approval || approval.connection_id !== binding.connectionId || Number(approval.generation) !== binding.generation || (approval.account ?? null) !== (binding.account ?? null)) throw new ProviderError('desktop_approval_changed', 'The native sign-in changed after this task was approved. Request and review a fresh task approval before running it.', 400);
      }
      const projectId = String(run.project_id), workerId = String(run.worker_id);
      const directory = await workDirectory(projectId, workerId);
      if (input.runtime === 'ollama' && options.maintenance?.applying()) throw new ProviderError('maintenance_in_progress', 'Local Ollama maintenance is applying an update. Wait for it to finish before starting local model work.', 409);
      const workspaceTools = input.runtime === 'ollama' && workflows.ownsRequest(projectId, workerId, String(run.task_id ?? ''), String(run.request_id));
      const scopedInput = workspaceTools ? { ...input, instructions: input.instructions.replace(TEXT_ONLY_DELIVERY_POLICY, '') + '\n\nThis explicitly started desktop build workflow has bounded workspace tools. Use list_files/read_file/write_file to produce index.html in this worker directory. Each write requires its exact owner permission; never bypass a denied action. Use check_html with declarative browser interactions and assertions to inspect actual functionality. Repair observed failures within your tool budget. No shell, package installation, external network, deployment or access outside this worker directory is provided. Finish by stating actual checks and remaining limitations. A checked artifact is still awaiting owner review.' } : input;
      return runtimes.start(scopedInput, { projectId, workerId, workDirectory: directory, ...(workspaceTools ? { workspaceTools: true } : {}), ...(binding.account ? { expectedAccount: binding.account } : {}) });
    },
    async poll(input: ProviderPollInput) {
      if (!isDesktopRuntime(input.runtime)) {
        if (input.apiKey.startsWith('desktop-connection:') || input.provider === 'ollama') throw new ProviderError('desktop_runtime_required', 'This local session has a different runtime.', 400);
        return providerDependencies.poll(input);
      }
      const binding = await boundHandle(input.apiKey, input.provider, input.runtime, false);
      const row = await store.first('SELECT r.project_id,r.worker_id FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.provider_session_id=? AND r.connection_id=? AND r.runtime=? AND p.owner_id=?', [input.providerSessionId, binding.connectionId, input.runtime, options.userId]);
      const job = runtimes.jobInfo(input.providerSessionId);
      if (!row || job && (job.provider !== binding.backend || job.projectId !== row.project_id || job.workerId !== row.worker_id)) throw new ProviderError('desktop_session_scope', 'This local session does not belong to the selected worker.', 400);
      if (!job) return { status: 'failed', providerSessionId: input.providerSessionId, output: '', error: 'The local session record is unavailable. Start a new request to retry.' };
      return runtimes.poll(input);
    },
  };
  const app = createApp(nativeDependencies);

  async function workflowDefinition({ projectId, workerId, taskId }: { projectId: string; workerId: string; taskId: string }) {
      const project = await store.project(projectId), task = await store.task(projectId, taskId), worker = await store.worker(projectId, workerId);
      if (project.archived || project.isTestOffice) throw new ApiFault(409, 'workflow_office_unavailable', 'Use an active local office for build workflows.');
      if (task.workerId !== workerId || worker.runtime !== 'ollama' || worker.status === 'paused') throw new ApiFault(409, 'workflow_worker_unavailable', 'Assign this task to an active Ollama worker.');
      if (!worker.connectionId) throw new ApiFault(409, 'connection_required', 'Connect a local model and choose it in the worker settings first.');
      const connection = await store.connection(worker.connectionId);
      if (connection.status !== 'connected') throw new ApiFault(409, 'connection_required', 'Reconnect this worker’s local model first.');
      const native = await store.first('SELECT d.generation,d.account FROM desktop_connections d WHERE d.id=? AND d.backend=?', [worker.connectionId, 'ollama']);
      if (!native) throw new ApiFault(409, 'connection_required', 'Use a verified local desktop connection.');
      const memory = await store.memory(projectId);
      const taskDefinitionRevision = definitionRevisions.get(projectId, taskId), projectDefinitionRevision = definitionRevisions.getProject(projectId);
      return { definitionHash: createHash('sha256').update(JSON.stringify({ task: [task.id, task.title, task.description, task.workerId, task.requiresApproval, taskDefinitionRevision], worker: [worker.id, worker.editRevision, worker.role, worker.instructions, worker.connectionId, worker.runtime, worker.model], connection: native, goal: [project.goal, projectDefinitionRevision], memory })).digest('hex'), taskDefinitionRevision, projectDefinitionRevision, project, task, worker, native, memory };
  }

  const workflows = createDesktopWorkflows({
    sqlite: database.sqlite,
    ownerId: options.userId,
    validateScope: workflowDefinition,
    async dispatch({ projectId, workerId, taskId, requestId, prompt }) {
      const worker = await store.worker(projectId, workerId), task = await store.task(projectId, taskId);
      const result = await beginRun(store, env, nativeDependencies, projectId, worker, prompt, requestId, task);
      if ('approval' in result) await store.exec(`INSERT OR IGNORE INTO desktop_approval_bindings(approval_id,connection_id,generation,account) SELECT a.id,d.id,d.generation,d.account FROM approvals a JOIN projects p ON p.id=a.project_id JOIN workers w ON w.id=a.worker_id AND w.project_id=a.project_id JOIN desktop_connections d ON d.id=w.connection_id WHERE a.id=? AND a.status='pending' AND p.owner_id=?`, [result.approval.id, options.userId]);
      await store.activity(projectId, workerId, 'workflow.attempt', 'Local build workflow needs attention or is working', 'Open Tasks to review the exact attempt, checks and required approvals.');
      return 'run' in result ? { runId: result.run.id } : { approvalId: String(result.approval.id) };
    },
    async poll(runId) {
      const scoped = await store.first('SELECT r.project_id FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND p.owner_id=?', [runId, options.userId]);
      if (!scoped) throw new ApiFault(404, 'run_not_found', 'The workflow run was not found.');
      await synchronizeProject(store, env, nativeDependencies, String(scoped.project_id), runId);
      const run = runFromRow(await store.run(String(scoped.project_id), runId));
      return { status: run.status === 'starting' ? 'running' : run.status, output: run.output, ...(run.error ? { error: run.error } : {}) };
    },
    async verify({ projectId, workerId, runId }) {
      const run = runFromRow(await store.run(projectId, runId));
      const job = run.providerSessionId ? runtimes.jobInfo(run.providerSessionId) : undefined;
      const scope = 'Recorded sandbox browser interactions and assertions on this exact standalone HTML source; owner review remains required.';
      if (!job || job.projectId !== projectId || job.workerId !== workerId || !job.workspaceTools || run.status !== 'completed' || run.error) return { passed: false, scope, detail: 'No complete, warning-free workspace-tool response is linked to this attempt.' };
      const evidence = [...(job.toolEvidence ?? [])].reverse().find(item => item.tool === 'check_html' && item.path === 'index.html');
      const artifact = (job.artifacts ?? []).find(item => item.path === 'index.html' && item.sha256 === evidence?.sourceSha256);
      const interactiveAssertion = evidence?.browserSteps?.some((step, index, steps) => (step.action === 'assert_value' || step.action === 'assert_text' && !!step.text.trim()) && steps.slice(0, index).some(previous => previous.action === 'click' || previous.action === 'fill'));
      if (!artifact || !evidence || evidence.kind !== 'html-browser' || evidence.status !== 'passed' || !evidence.checks?.length || !evidence.checks.every(check => check.passed) || !interactiveAssertion) return { passed: false, scope, detail: 'Use check_html on index.html with browser interactions followed by behavioral assertions that exercise the requested behavior. Include click/fill then assert_text/assert_value. Static or visibility-only checks do not verify interactive behavior.' };
      const directory = await workDirectory(projectId, workerId);
      const filename = join(directory, 'index.html'), info = await lstat(filename);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || await realpath(filename) !== filename) return { passed: false, scope, detail: 'The checked file is no longer a regular private workspace artifact.' };
      const current = await readFile(filename);
      if (createHash('sha256').update(current).digest('hex') !== artifact.sha256 || current.toString('utf8') !== artifact.content) return { passed: false, scope, detail: 'The artifact changed after its recorded browser checks. Run check_html again.' };
      if (current.length > 80_000) return { passed: false, scope, detail: 'The checked HTML exceeds the 80,000-byte Results limit. Reduce the standalone app and recheck it.' };
      if (!run.taskId) return { passed: false, scope, detail: 'The workflow has no exact task to verify.' };
      const definition = await workflowDefinition({ projectId, workerId, taskId: run.taskId });
      const task = definition.task, now = stamp();
      const inserted = await store.exec(`INSERT INTO project_results(id,project_id,title,kind,status,summary,content,url,worker_id,task_id,run_id,file_id,created_at,updated_at) SELECT ?,?,?,?,?,?,?,NULL,?,?,?,NULL,?,? WHERE NOT EXISTS(SELECT 1 FROM project_results WHERE id=?) AND EXISTS(SELECT 1 FROM desktop_workflows f JOIN projects p ON p.id=f.project_id JOIN workers w ON w.id=f.worker_id AND w.project_id=f.project_id JOIN tasks t ON t.id=f.task_id AND t.project_id=f.project_id JOIN desktop_connections d ON d.id=w.connection_id JOIN provider_connections c ON c.id=d.id AND c.owner_id=p.owner_id LEFT JOIN project_memory m ON m.project_id=p.id WHERE f.owner_id=? AND p.owner_id=f.owner_id AND f.project_id=? AND f.worker_id=? AND f.run_id=? AND f.status='running' AND f.phase='verifying' AND f.stop_pending=0 AND f.deadline_at>? AND p.archived=0 AND w.status<>'paused' AND t.worker_id=w.id AND t.title=? AND t.description=? AND f.definition_hash=? AND w.edit_revision=? AND p.goal=? AND m.updated_at IS ? AND d.generation=? AND d.account IS ? AND t.requires_approval=? AND f.task_definition_revision=? AND EXISTS(SELECT 1 FROM desktop_task_definition_revisions td WHERE td.task_id=t.id AND td.project_id=p.id AND td.owner_id=p.owner_id AND td.revision=f.task_definition_revision) AND f.project_definition_revision=? AND EXISTS(SELECT 1 FROM desktop_project_definition_revisions pd WHERE pd.project_id=p.id AND pd.owner_id=p.owner_id AND pd.revision=f.project_definition_revision) AND c.status='connected')`, [runId, projectId, (task?.title ?? 'Local build').slice(0, 160), 'code', 'ready_for_review', `Local build: ${evidence.checks.length} recorded checks passed. Try the interactive preview and review the requested behavior. Detailed checks are available below the preview.`, artifact.content, workerId, run.taskId, runId, now, now, runId, options.userId, projectId, workerId, runId, now, definition.task.title, definition.task.description, definition.definitionHash, definition.worker.editRevision ?? 0, definition.project.goal, definition.memory.updatedAt, definition.native.generation, definition.native.account, Number(definition.task.requiresApproval), definition.taskDefinitionRevision, definition.projectDefinitionRevision]);
      if (!inserted.meta.changes) {
        const existing = await store.first('SELECT r.content,r.kind FROM project_results r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.project_id=? AND r.worker_id=? AND r.task_id IS ? AND r.run_id=? AND p.owner_id=?', [runId, projectId, workerId, run.taskId, runId, options.userId]);
        if (existing?.content === artifact.content && existing.kind === 'code') return { passed: true, scope, detail: evidence.summary, sourceHash: artifact.sha256, artifact: 'index.html' };
        return { passed: false, scope, detail: 'The workflow was stopped, expired or changed during verification. No new review result was published.' };
      }
      await store.activity(projectId, workerId, 'workflow.checked', 'Checked build is ready for your review', `Result ${runId}; ${evidence.checks.length} recorded checks. This is not automatic owner acceptance.`);
      return { passed: true, scope, detail: evidence.summary, sourceHash: artifact.sha256, artifact: 'index.html' };
    },
    async cancel(runId) {
      const row = await store.first('SELECT r.* FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND p.owner_id=?', [runId, options.userId]);
      if (!row) throw new ApiFault(404, 'run_not_found', 'The workflow run was not found.');
      if (row.provider_session_id && runtimes.cancelJob && (runtimes.isJobActive?.(String(row.provider_session_id)) ?? ['starting', 'running'].includes(String(row.status)))) await runtimes.cancelJob(String(row.provider_session_id));
      await synchronizeProject(store, env, nativeDependencies, String(row.project_id), runId);
      const current = await store.run(String(row.project_id), runId);
      if (['starting', 'running'].includes(String(current.status))) throw new ApiFault(409, 'run_stop_unconfirmed', 'This run could not be confirmed stopped. Review its current state before starting more work.');
    },
  });
  let workflowTickRunning = false;
  const workflowTimer = setInterval(() => {
    if (workflowTickRunning) return;
    workflowTickRunning = true;
    void workflows.tick().catch(() => {}).finally(() => { workflowTickRunning = false; });
  }, 2_000);
  workflowTimer.unref();

  async function desktopStatus(providers?: Awaited<ReturnType<DesktopRuntimes['status']>>): Promise<DesktopStatus> {
    const states = providers ?? await providerStates();
    const permissions = [];
    for (const permission of runtimes.permissions()) {
      const job = runtimes.jobInfo(permission.jobId);
      if (!job) continue;
      const scope = await store.first(`SELECT p.name AS project_name,w.name AS worker_name FROM projects p JOIN workers w ON w.project_id=p.id WHERE p.id=? AND w.id=? AND p.owner_id=? AND EXISTS(SELECT 1 FROM runs r WHERE r.project_id=p.id AND r.worker_id=w.id AND r.provider_session_id=? AND r.status IN ('starting','running'))`, [job.projectId, job.workerId, options.userId, permission.jobId]);
      if (scope) permissions.push({ ...permission, projectId: job.projectId, workerId: job.workerId, projectName: String(scope.project_name), workerName: String(scope.worker_name) });
    }
    return { mode: 'desktop', platform: options.platform, version: options.version, dataDirectory: options.dataDirectory, providers: states, permissions, downloads: runtimes.downloads(), hardware: await hardware() };
  }

  async function assertIdleBackend(backend: DesktopProvider) {
    const active = await store.first(`SELECT r.id FROM runs r JOIN projects p ON p.id=r.project_id JOIN desktop_connections d ON d.id=r.connection_id WHERE d.backend=? AND p.owner_id=? AND r.status IN ('starting','running') LIMIT 1`, [backend, options.userId]);
    if (active) throw new ApiFault(409, 'connection_in_use', 'Wait for this tool’s active runs before changing its sign-in.');
  }

  async function invalidateNativeApprovals(backend: DesktopProvider) {
    const now = stamp();
    await store.db.batch([
      store.statement(`UPDATE approvals SET status='rejected',decided_at=? WHERE status='pending' AND worker_id IN (SELECT w.id FROM workers w JOIN projects p ON p.id=w.project_id JOIN desktop_connections d ON d.id=w.connection_id WHERE d.backend=? AND p.owner_id=?)`, [now, backend, options.userId]),
      store.statement(`UPDATE tasks SET status='queued',updated_at=? WHERE status='needs_approval' AND worker_id IN (SELECT w.id FROM workers w JOIN projects p ON p.id=w.project_id JOIN desktop_connections d ON d.id=w.connection_id WHERE d.backend=? AND p.owner_id=?)`, [now, backend, options.userId]),
      store.statement(`UPDATE provider_connections SET status='error',models_json='[]' WHERE owner_id=? AND id IN (SELECT id FROM desktop_connections WHERE backend=?)`, [options.userId, backend]),
      store.statement(`UPDATE workers SET status=CASE WHEN status='paused' THEN 'paused' ELSE 'idle' END,current_task=NULL WHERE connection_id IN (SELECT id FROM desktop_connections WHERE backend=?) AND NOT EXISTS(SELECT 1 FROM runs r WHERE r.project_id=workers.project_id AND r.worker_id=workers.id AND r.status IN ('starting','running')) AND EXISTS(SELECT 1 FROM projects p WHERE p.id=workers.project_id AND p.owner_id=?)`, [backend, options.userId]),
    ]);
  }

  async function connect(backend: DesktopProvider) {
    await assertIdleBackend(backend);
    const state = (await providerStates()).find(item => item.provider === backend);
    if (state?.requiresProviderApproval) throw new ApiFault(409, 'provider_approval_required', providerApprovalMessage);
    const requiredAuth = backend === 'ollama' ? 'local' : 'subscription';
    if (!state?.installed || !state.authenticated || state.status !== 'ready' || state.authMode !== requiredAuth) throw new ApiFault(409, 'desktop_sign_in_required', 'Finish signing in with the official tool, or start Ollama, then refresh its status.');
    const models = state.models;
    if (!models.length) throw new ApiFault(409, 'desktop_models_required', backend === 'ollama' ? 'Download a local model first, then connect Ollama.' : 'No models were returned by this tool. Refresh its status before connecting.');
    const previous = await store.first('SELECT c.id FROM provider_connections c JOIN desktop_connections d ON d.id=c.id WHERE c.owner_id=? AND d.backend=?', [options.userId, backend]);
    const id = previous ? String(previous.id) : identifier();
    if (previous) await invalidateNativeApprovals(backend);
    const encrypted = await encryptSecret(`desktop-connection:${backend}:${id}`, options.encryptionKey, options.userId, id);
    const now = stamp();
    await store.db.batch([
      store.statement(`INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status,models_json,created_at) VALUES (?,?,?,?,?,'connected',?,?) ON CONFLICT(id) DO UPDATE SET encrypted_key=excluded.encrypted_key,status='connected',models_json=excluded.models_json`, [id, options.userId, nameFor[backend], providerFor[backend], encrypted, JSON.stringify(models), now]),
      store.statement('INSERT INTO desktop_connections(id,backend,created_at,account,generation) VALUES (?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET account=excluded.account,generation=desktop_connections.generation+1', [id, backend, now, state.account?.slice(0, 320) ?? null]),
    ]);
    return enrichConnection(connectionFromRow(await store.connection(id)), [state]);
  }

  async function refreshNativeConnections(states: Awaited<ReturnType<DesktopRuntimes['status']>>) {
    for (const state of states) {
      const existing = await store.first('SELECT c.id,c.status,d.account FROM provider_connections c JOIN desktop_connections d ON d.id=c.id WHERE c.owner_id=? AND d.backend=?', [options.userId, state.provider]);
      if (!existing || existing.status !== 'connected') continue;
      if (!state.installed || !state.authenticated || state.status !== 'ready' || state.authMode !== (state.provider === 'ollama' ? 'local' : 'subscription') || (existing.account || state.account) && existing.account !== state.account) await invalidateNativeApprovals(state.provider);
      else {
        const models = JSON.stringify(state.models);
        await store.exec('UPDATE provider_connections SET models_json=? WHERE id=? AND owner_id=? AND models_json<>?', [models, existing.id, options.userId, models]);
      }
    }
  }

  function enrichConnection(connection: Connection, states: Awaited<ReturnType<DesktopRuntimes['status']>> = []): Connection {
    const row = database.sqlite.prepare('SELECT d.backend,d.account FROM desktop_connections d JOIN provider_connections c ON c.id=d.id WHERE d.id=? AND c.owner_id=?').get(connection.id, options.userId);
    if (!row) return { ...connection, authMode: 'api-key' };
    const backend = row.backend as DesktopProvider;
    const state = states.find(item => item.provider === backend && connection.provider === providerFor[backend] && (!row.account && !item.account || row.account === item.account));
    const usable = connection.status === 'connected' && state?.installed && state.authenticated && state.status === 'ready' && state.authMode === (backend === 'ollama' ? 'local' : 'subscription');
    return { ...connection, desktopProvider: backend, authMode: backend === 'ollama' ? 'local' : 'subscription', ...(usable ? { ...(state.modelCatalog ? { modelCatalog: state.modelCatalog } : {}), modelDescriptors: state.modelDescriptors?.filter(model => connection.models.includes(model.id)) ?? [] } : { modelCatalog: { status: 'unavailable', message: 'This saved connection has no currently verified model catalog. Reconnect its native account before selecting models.' }, modelDescriptors: [] }) };
  }

  function enrichRun(run: Run): Run {
    if (!isDesktopRuntime(run.runtime)) return { ...run, executionSource: 'provider-api' };
    const job = run.providerSessionId ? runtimes.jobInfo(run.providerSessionId) : undefined;
    const scoped = job && job.projectId === run.projectId && job.workerId === run.workerId ? job : undefined;
    return { ...run, executionSource: run.runtime as 'desktop-codex' | 'desktop-claude' | 'ollama', ...(scoped ? { desktopJob: scoped } : {}) };
  }

  function enrichJson(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(enrichJson);
    if (!value || typeof value !== 'object') return value;
    const object = value as Record<string, unknown>;
    if (typeof object.id === 'string' && typeof object.projectId === 'string' && typeof object.workerId === 'string' && typeof object.runtime === 'string' && 'providerSessionId' in object && 'output' in object) return enrichRun(object as unknown as Run);
    if (typeof object.id === 'string' && typeof object.projectId === 'string' && typeof object.title === 'string' && 'requiresApproval' in object && 'workerId' in object && !('runtime' in object)) {
      const workflow = database.sqlite.prepare(`SELECT f.id,f.worker_id,f.task_definition_revision,f.project_definition_revision,f.status,f.attempt,f.max_attempts,f.stop_pending,r.status AS result_status FROM desktop_workflows f JOIN projects p ON p.id=f.project_id LEFT JOIN project_results r ON r.id=f.run_id AND r.run_id=f.run_id AND r.project_id=f.project_id AND r.worker_id=f.worker_id AND r.task_id=f.task_id WHERE f.project_id=? AND f.task_id=? AND f.owner_id=? AND p.owner_id=f.owner_id ORDER BY f.created_at DESC,f.rowid DESC LIMIT 1`).get(object.projectId, object.id, options.userId);
      if (workflow) return { ...object, buildWorkflow: { id: String(workflow.id), status: String(workflow.status), attempt: Number(workflow.attempt), maxAttempts: Number(workflow.max_attempts), stopPending: !!workflow.stop_pending, definitionChanged: workflow.worker_id !== object.workerId || workflow.task_definition_revision === null || Number(workflow.task_definition_revision) !== definitionRevisions.get(object.projectId, object.id) || workflow.project_definition_revision === null || Number(workflow.project_definition_revision) !== definitionRevisions.getProject(object.projectId), resultStatus: workflow.result_status === null ? null : String(workflow.result_status) } };
    }
    return Object.fromEntries(Object.entries(object).map(([key, item]) => [key, enrichJson(item)]));
  }

  async function localRoute(request: Request, path: string): Promise<Response | null> {
    const runCancellation = path.match(/^\/api\/desktop\/projects\/([a-f0-9-]{36})\/runs\/([a-f0-9-]{36})\/cancel$/);
    if (runCancellation && request.method === 'POST') {
      await jsonBody(request, z.object({}).strict());
      const projectId = runCancellation[1]!, run = runFromRow(await store.run(projectId, runCancellation[2]!));
      if (!isDesktopRuntime(run.runtime)) throw new ApiFault(409, 'local_run_required', 'This cancellation control is for a local desktop run.');
      const job = run.providerSessionId ? runtimes.jobInfo(run.providerSessionId) : undefined;
      if (!['starting', 'running'].includes(run.status) && !job) return response({ run: enrichRun(run) });
      const backend = run.runtime === 'desktop-codex' ? 'codex' : run.runtime === 'desktop-claude' ? 'claude-code' : 'ollama';
      if (!job || job.id !== run.providerSessionId || job.provider !== backend || job.projectId !== projectId || job.workerId !== run.workerId || !runtimes.cancelJob) throw new ApiFault(409, 'run_stop_unavailable', 'The exact local run cannot be stopped yet. Refresh its current state.');
      if (runtimes.isJobActive?.(job.id) ?? ['starting', 'running'].includes(run.status)) await runtimes.cancelJob(job.id);
      await synchronizeProject(store, env, nativeDependencies, projectId, run.id);
      const stopped = runFromRow(await store.run(projectId, run.id));
      if (['starting', 'running'].includes(stopped.status)) throw new ApiFault(409, 'run_stop_unconfirmed', 'Cancellation was requested. Refresh to confirm the local run stopped.');
      return response({ run: enrichRun(stopped) });
    }
    const workflowPath = path.match(/^\/api\/desktop\/projects\/([a-f0-9-]{36})\/workflows(?:\/([a-f0-9-]{36})\/(continue|cancel))?$/);
    if (workflowPath) {
      const projectId = z.string().uuid().parse(workflowPath[1]);
      await store.project(projectId);
      if (!workflowPath[2] && request.method === 'GET') return response({ workflows: await workflows.list(projectId) });
      if (!workflowPath[2] && request.method === 'POST') {
        const input = await jsonBody(request, z.object({ taskId: z.string().uuid(), maxAttempts: z.number().int().min(1).max(5).default(3), maxDurationMinutes: z.number().int().min(1).max(30).default(10) }).strict());
        const task = await store.task(projectId, input.taskId);
        if (!task.workerId) throw new ApiFault(409, 'worker_required', 'Assign a local worker to the task first.');
        const workflow = await workflows.create({ projectId, workerId: task.workerId, taskId: task.id, goal: `${task.title}\n\n${task.description}`, maxAttempts: input.maxAttempts, maxDurationMinutes: input.maxDurationMinutes });
        return response({ workflow: await workflows.start(projectId, workflow.id) }, 201);
      }
      if (workflowPath[2] && request.method === 'POST') {
        await jsonBody(request, z.object({}).strict());
        const id = z.string().uuid().parse(workflowPath[2]);
        const workflow = workflowPath[3] === 'cancel' ? await workflows.cancel(projectId, id) : await workflows.continue(projectId, id);
        return response({ workflow });
      }
      throw new ApiFault(400, 'method_not_allowed', 'Use the displayed workflow action.');
    }
    if (path === '/api/desktop/backups/export' || path === '/api/desktop/backups/restore') {
      if (request.method !== 'POST' || !options.portableBackup) throw new ApiFault(409, 'backup_unavailable', 'Open this workspace in the desktop application to use its native backup dialogs.');
      const { passphrase } = await jsonBody(request, z.object({ passphrase: z.string().min(12).max(1024) }).strict());
      const active = await store.first("SELECT r.id FROM runs r JOIN projects p ON p.id=r.project_id WHERE p.owner_id=? AND r.status IN ('starting','running') LIMIT 1", [options.userId]);
      const pendingWorkflow = database.sqlite.prepare("SELECT id FROM desktop_workflows WHERE owner_id=? AND (status IN ('idle','running','waiting_approval','interrupted') OR stop_pending=1) LIMIT 1").get(options.userId);
      if (active || runtimes.hasActiveWork() || pendingWorkflow || options.maintenance?.applying()) throw new ApiFault(409, 'workspace_busy', 'Finish or cancel pending build workflows, local runs and downloads before moving workspace data.');
      if (dataTransferActive) throw new ApiFault(409, 'workspace_transfer_active', 'Finish the current native backup dialog first.');
      dataTransferActive = true;
      try { return response(path.endsWith('/export') ? await options.portableBackup.export(passphrase) : await options.portableBackup.restore(passphrase)); }
      catch { throw new ApiFault(400, 'backup_failed', 'The backup operation could not complete. Check the backup passphrase and choose a new writable destination. The current workspace was preserved.'); }
      finally { dataTransferActive = false; }
    }
    if (path === '/api/desktop/maintenance' || path.startsWith('/api/desktop/maintenance/') || /^\/api\/desktop\/runtime\/(install|start|cancel)$/.test(path) || ['/api/desktop/models/track', '/api/desktop/models/update'].includes(path)) {
      const maintenance = options.maintenance;
      if (!maintenance) throw new ApiFault(503, 'maintenance_unavailable', 'Maintenance is unavailable in this desktop session. Restart an updated application.');
      if (path === '/api/desktop/maintenance' && request.method === 'GET') return response(maintenance.status());
      if (path === '/api/desktop/maintenance/check' && request.method === 'POST') {
        if (request.body) await jsonBody(request, z.object({}).strict());
        return response(await maintenance.check());
      }
      if (path === '/api/desktop/maintenance/settings' && request.method === 'POST') {
        const input = await jsonBody(request, z.object({ autoCheck: z.boolean().optional(), autoRuntimeUpdates: z.boolean().optional(), autoModelUpdates: z.boolean().optional() }).strict());
        return response(maintenance.updateSettings({ ...(input.autoCheck === undefined ? {} : { autoCheck: input.autoCheck }), ...(input.autoRuntimeUpdates === undefined ? {} : { autoRuntimeUpdates: input.autoRuntimeUpdates }), ...(input.autoModelUpdates === undefined ? {} : { autoModelUpdates: input.autoModelUpdates }) }));
      }
      const runtime = path.match(/^\/api\/desktop\/runtime\/(install|start|cancel)$/);
      if (runtime && request.method === 'POST') {
        if (request.body) await jsonBody(request, z.object({}).strict());
        return response(await (runtime[1] === 'install' ? maintenance.installRuntime() : runtime[1] === 'start' ? maintenance.startRuntime() : maintenance.cancelRuntime()));
      }
      if (path === '/api/desktop/models/track' && request.method === 'POST') {
        const { models, enabled } = await jsonBody(request, z.object({ models: z.array(trackedTag).min(1).max(200).refine(items => new Set(items).size === items.length), enabled: z.boolean() }).strict());
        return response(await maintenance.trackModels(models, enabled));
      }
      if (path === '/api/desktop/models/update' && request.method === 'POST') {
        const { models } = await jsonBody(request, z.object({ models: z.array(trackedTag).min(1).max(8).refine(items => new Set(items).size === items.length).optional() }).strict());
        return response(await maintenance.updateModels(models));
      }
      throw new ApiFault(404, 'not_found', 'This maintenance operation was not found.');
    }
    if (path === '/api/desktop/status' && request.method === 'GET') {
      const states = await providerStates(); await refreshNativeConnections(states);
      return response(await desktopStatus(states));
    }
    if (path === '/api/desktop/models/refresh' && request.method === 'POST') {
      await jsonBody(request, z.object({}).strict());
      const states = await providerStates(true); await refreshNativeConnections(states);
      return response({ desktop: await desktopStatus(states), connections: (await store.connections()).map(connection => enrichConnection(connection, states)) });
    }
    if (path === '/api/desktop/login' && request.method === 'POST') {
      const { provider } = await jsonBody(request, backendRequest);
      if (provider === 'ollama') throw new ApiFault(400, 'login_not_required', 'Ollama runs locally and has no subscription sign-in.');
      await assertIdleBackend(provider); await invalidateNativeApprovals(provider);
      return response({ login: await runtimes.login(provider) });
    }
    if (path === '/api/desktop/logout' && request.method === 'POST') {
      const { provider } = await jsonBody(request, backendRequest);
      await assertIdleBackend(provider); await invalidateNativeApprovals(provider);
      await runtimes.logout(provider); return response({ loggedOut: true });
    }
    if (path === '/api/desktop/open-tool' && request.method === 'POST') {
      const { provider } = await jsonBody(request, z.object({ provider: z.literal('claude-code') }).strict());
      await runtimes.openOfficialTool(provider); return response({ opened: true });
    }
    if (path === '/api/desktop/connections' && request.method === 'POST') return response({ connection: await connect((await jsonBody(request, backendRequest)).provider) }, 201);
    if (path === '/api/desktop/models/catalog' && request.method === 'GET') return response({ models: localModelCatalog, packs: localModelPacks, updatedAt: localModelCatalogUpdatedAt });
    if (path === '/api/desktop/models/pull' && request.method === 'POST') {
      if (options.maintenance?.applying()) throw new ApiFault(409, 'maintenance_in_progress', 'Wait for the current maintenance update before downloading more models.');
      const { model } = await jsonBody(request, z.object({ model: modelTag }).strict());
      const download = await runtimes.pullModel(model);
      if (options.maintenance && localModelCatalog.some(entry => entry.tag === model)) await options.maintenance.trackModels([model], true, 'download');
      return response({ download }, 202);
    }
    if (path === '/api/desktop/models/pull-batch' && request.method === 'POST') {
      if (options.maintenance?.applying()) throw new ApiFault(409, 'maintenance_in_progress', 'Wait for the current maintenance update before downloading more models.');
      const { models } = await jsonBody(request, z.object({ models: z.array(modelTag).min(1).max(8).refine(items => new Set(items).size === items.length) }).strict());
      const downloads = await runtimes.pullModels(models);
      const selected = models.filter(model => localModelCatalog.some(entry => entry.tag === model));
      if (options.maintenance && selected.length) await options.maintenance.trackModels(selected, true, 'download');
      return response({ downloads }, 202);
    }
    const cancellation = path.match(/^\/api\/desktop\/models\/downloads\/([a-zA-Z0-9._:-]{1,200})\/cancel$/);
    if (cancellation && request.method === 'POST') {
      if (request.body) await jsonBody(request, z.object({}).strict());
      const download = runtimes.downloads().find(item => item.id === cancellation[1]);
      if (!download) throw new ApiFault(404, 'download_not_found', 'This local model download was not found.');
      if (!['queued', 'downloading', 'cancelled'].includes(download.status)) throw new ApiFault(409, 'download_finished', 'This download is no longer queued or downloading. Refresh its current status.');
      await runtimes.cancelDownload(download.id); return response({ cancelled: true });
    }
    const permission = path.match(/^\/api\/desktop\/permissions\/([a-zA-Z0-9._:-]{1,200})\/decision$/);
    if (permission && request.method === 'POST') {
      const { decision } = await jsonBody(request, z.object({ decision: z.enum(['allow-once', 'deny']) }).strict());
      const known = runtimes.permissions().find(item => item.id === permission[1]);
      if (!known) throw new ApiFault(404, 'permission_not_found', 'This native permission request is no longer pending.');
      const job = runtimes.jobInfo(known.jobId);
      const run = await store.first(`SELECT r.id FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.provider_session_id=? AND r.project_id=? AND r.worker_id=? AND p.owner_id=? AND r.status IN ('starting','running')`, [known.jobId, job?.projectId ?? '', job?.workerId ?? '', options.userId]);
      if (!job || !run) throw new ApiFault(404, 'permission_not_found', 'This permission does not belong to an active worker in this office.');
      await runtimes.decidePermission(known.id, decision);
      await store.activity(job.projectId, job.workerId, 'desktop.permission.decided', `Native tool permission ${decision === 'allow-once' ? 'allowed once' : 'denied'}`, `${known.kind}: ${known.title}`);
      return response({ decided: true });
    }
    if (path.startsWith('/api/desktop/')) throw new ApiFault(404, 'not_found', 'This desktop operation was not found.');
    return null;
  }

  return {
    async fetch(request: Request): Promise<Response> {
      try {
        if (disposed) throw new ApiFault(503, 'desktop_stopping', 'The desktop workspace is shutting down.');
        if (request.headers.get('oai-authenticated-user-id') !== options.userId) throw new ApiFault(401, 'desktop_sign_in_required', 'Open this workspace through the desktop app.');
        const url = new URL(request.url);
        if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
          if (dataTransferActive) throw new ApiFault(409, 'workspace_transfer_active', 'Finish or cancel the native backup dialog before changing this workspace.');
          const origin = request.headers.get('origin');
          if (origin && origin !== url.origin) throw new ApiFault(403, 'origin_rejected', 'This request must come from the desktop app.');
        }
        const local = await localRoute(request, url.pathname); if (local) return local;
        const removed = url.pathname.match(/^\/api\/connections\/([a-f0-9-]{36})$/);
        if (removed && request.method === 'DELETE') {
          const native = await store.first('SELECT d.backend FROM desktop_connections d JOIN provider_connections c ON c.id=d.id WHERE d.id=? AND c.owner_id=?', [removed[1], options.userId]);
          if (native) { await assertIdleBackend(native.backend as DesktopProvider); await invalidateNativeApprovals(native.backend as DesktopProvider); }
        }
        const states = url.pathname === '/api/connections' && request.method === 'GET' ? await providerStates() : undefined;
        if (states) await refreshNativeConnections(states);
        const result = await app.fetch(request, env);
        if (result.ok) await store.exec(`INSERT OR IGNORE INTO desktop_approval_bindings(approval_id,connection_id,generation,account) SELECT a.id,d.id,d.generation,d.account FROM approvals a JOIN projects p ON p.id=a.project_id JOIN workers w ON w.id=a.worker_id AND w.project_id=a.project_id JOIN desktop_connections d ON d.id=w.connection_id WHERE a.status='pending' AND p.owner_id=?`, [options.userId]);
        if (!result.headers.get('content-type')?.startsWith('application/json')) return result;
        let body: unknown = await result.json();
        if (result.ok && body && typeof body === 'object') {
          const object = body as Record<string, unknown>;
          if (url.pathname === '/api/session') body = { ...object, desktop: true };
          else if (url.pathname === '/api/connections' && request.method === 'GET') body = { ...object, connections: Array.isArray(object.connections) ? object.connections.map(item => enrichConnection(item as Connection, states)) : [], desktop: await desktopStatus(states) };
          else body = enrichJson(body);
        }
        return new Response(JSON.stringify(body), { status: result.status, headers: result.headers });
      } catch (error) {
        if (error instanceof ApiFault) return response({ error: { code: error.code, message: error.message } }, error.status);
        if (error instanceof ProviderError) return response({ error: { code: error.code, message: error.message } }, error.status >= 400 && error.status <= 599 ? error.status : 503);
        if (error instanceof MaintenanceError) return response({ error: { code: 'maintenance_not_ready', message: error.message } }, 409);
        if (error instanceof DesktopWorkflowError) return response({ error: { code: error.code, message: error.message } }, error.status);
        return response({ error: { code: 'desktop_operation_failed', message: 'The desktop operation could not be completed. Refresh the tool status and try again.' } }, 503);
      }
    },
    hasActiveDataTransfer() { return dataTransferActive; },
    async dispose() { disposed = true; clearInterval(workflowTimer); const stopped = workflows.dispose(); try { await runtimes.dispose(); } finally { await stopped; } },
  };
}

export type DesktopOffice = ReturnType<typeof createDesktopOffice>;
