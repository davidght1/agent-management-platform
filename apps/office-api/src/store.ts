import type { Activity, Approval, Connection, Message, Project, ProjectFile, ProjectMemory, Run, Task, Worker } from '@amp/office-contracts';
import { OUTPUT_INCOMPLETE_PREFIX } from '@amp/office-contracts';
import { ApiFault } from './types.js';

export type Row = Record<string, unknown>;
export const stamp = () => new Date().toISOString();
export const identifier = () => crypto.randomUUID();
export const CHATGPT_TEST_MODEL_LABEL = 'ChatGPT-assisted test';
const str = (row: Row, key: string) => String(row[key] ?? '');
const nullable = (row: Row, key: string) => row[key] == null ? null : String(row[key]);
const boolean = (row: Row, key: string) => Number(row[key]) === 1;
function categoriesFromRow(row: Row): string[] {
  try { const value: unknown = JSON.parse(str(row, 'categories_json') || '[]'); return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter((item) => item.length > 0 && item.length <= 50))].slice(0, 8) : []; } catch { return []; }
}
export const projectFromRow = (r: Row): Project => ({ id: str(r, 'id'), name: str(r, 'name'), description: str(r, 'description'), goal: str(r, 'goal'), theme: str(r, 'theme'), categories: categoriesFromRow(r), repositoryUrl: nullable(r, 'repository_url'), archived: boolean(r, 'archived'), createdAt: str(r, 'created_at'), updatedAt: str(r, 'updated_at'), workerCount: Number(r.worker_count ?? 0), departmentCount: Number(r.department_count ?? 0), runningCount: Number(r.running_count ?? 0), pendingApprovalCount: Number(r.pending_approval_count ?? 0), ...(boolean(r, 'is_test_office') ? { isTestOffice: true } : {}) });
export const workerFromRow = (r: Row): Worker => {
  const isTestOffice = boolean(r, 'is_test_office');
    return { id: str(r, 'id'), projectId: str(r, 'project_id'), name: str(r, 'name'), role: str(r, 'role'), jobTitle: str(r, 'job_title'), department: str(r, 'department'), reportingManagerId: nullable(r, 'reporting_manager_id'), workspace: str(r, 'workspace'), instructions: str(r, 'instructions'), connectionId: isTestOffice ? null : nullable(r, 'connection_id'), provider: isTestOffice ? null : nullable(r, 'provider') as Worker['provider'], runtime: isTestOffice ? 'chat' : str(r, 'runtime') as Worker['runtime'], model: isTestOffice ? CHATGPT_TEST_MODEL_LABEL : str(r, 'model'), color: str(r, 'color'), avatar: Number(r.avatar ?? 0), isManager: boolean(r, 'is_manager'), status: str(r, 'public_status') as Worker['status'] || str(r, 'status') as Worker['status'], currentTask: Number(r.active_conversation ?? 0) === 1 ? isTestOffice ? 'Preparing a ChatGPT-assisted test response' : 'Responding in worker conversation' : nullable(r, 'active_task_title'), createdAt: str(r, 'created_at'), editRevision: Number(r.edit_revision ?? 0) };
};
export const messageFromRow = (r: Row): Message => ({ id: str(r, 'id'), projectId: str(r, 'project_id'), workerId: str(r, 'worker_id'), role: str(r, 'role') as Message['role'], content: str(r, 'content'), runId: nullable(r, 'run_id'), createdAt: str(r, 'created_at') });
export const taskFromRow = (r: Row): Task => ({ id: str(r, 'id'), projectId: str(r, 'project_id'), workerId: nullable(r, 'worker_id'), title: str(r, 'title'), description: str(r, 'description'), status: str(r, 'status') as Task['status'], requiresApproval: boolean(r, 'requires_approval'), createdAt: str(r, 'created_at'), updatedAt: str(r, 'updated_at') });
export const approvalFromRow = (r: Row): Approval => ({ id: str(r, 'id'), projectId: str(r, 'project_id'), taskId: str(r, 'task_id'), workerId: nullable(r, 'worker_id'), title: str(r, 'title'), description: str(r, 'description'), status: str(r, 'status') as Approval['status'], createdAt: str(r, 'created_at'), decidedAt: nullable(r, 'decided_at') });
export const activityFromRow = (r: Row): Activity => {
  const kind = str(r, 'kind');
  const detail = kind === 'run.requested' ? nullable(r, 'run_task_title') ?? 'New conversation request' : kind === 'run.completed' ? 'Response saved; product behavior has not been independently verified.' : kind === 'run.cancelled' ? 'The run was cancelled.' : str(r, 'detail');
  return { id: str(r, 'id'), projectId: str(r, 'project_id'), workerId: nullable(r, 'worker_id'), kind, title: str(r, 'title'), detail, createdAt: str(r, 'created_at') };
};
export const fileFromRow = (r: Row): ProjectFile => ({ id: str(r, 'id'), projectId: str(r, 'project_id'), name: str(r, 'name'), mimeType: str(r, 'mime_type'), size: Number(r.size ?? 0), createdAt: str(r, 'created_at') });
export const runFromRow = (r: Row): Run => ({ id: str(r, 'id'), projectId: str(r, 'project_id'), workerId: str(r, 'worker_id'), taskId: nullable(r, 'task_id'), provider: str(r, 'provider') as Run['provider'], runtime: str(r, 'runtime') as Run['runtime'], model: str(r, 'model'), status: str(r, 'status') as Run['status'], providerSessionId: nullable(r, 'provider_session_id'), output: str(r, 'output'), error: nullable(r, 'error'), createdAt: str(r, 'created_at'), finishedAt: nullable(r, 'finished_at') });
export const connectionFromRow = (r: Row): Connection => {
  let models: string[] = [];
  try { const value: unknown = JSON.parse(str(r, 'models_json')); if (Array.isArray(value)) models = value.filter((model): model is string => typeof model === 'string'); } catch { /* Invalid metadata is never credential output. */ }
  return { id: str(r, 'id'), name: str(r, 'name'), provider: str(r, 'provider') as Connection['provider'], status: str(r, 'status') as Connection['status'], models, createdAt: str(r, 'created_at') };
};

const projectSelect = `SELECT p.*, (SELECT count(*) FROM workers w WHERE w.project_id=p.id) AS worker_count,
 (SELECT count(DISTINCT w.department) FROM workers w WHERE w.project_id=p.id AND trim(w.department)<>'') AS department_count,
 ((SELECT count(*) FROM runs r WHERE r.project_id=p.id AND r.status IN ('starting','running')) + (SELECT count(*) FROM external_test_runs er WHERE er.project_id=p.id AND er.status='working')) AS running_count,
 EXISTS(SELECT 1 FROM external_test_offices eto WHERE eto.project_id=p.id AND eto.owner_id=p.owner_id) AS is_test_office,
 (SELECT count(*) FROM approvals a WHERE a.project_id=p.id AND a.status='pending') AS pending_approval_count FROM projects p`;
const workerRunSummary = `EXISTS(SELECT 1 FROM external_test_offices eto WHERE eto.project_id=w.project_id AND eto.owner_id=p.owner_id) AS is_test_office,
 CASE WHEN w.status='paused' THEN 'paused' WHEN EXISTS(SELECT 1 FROM external_test_runs er WHERE er.project_id=w.project_id AND er.worker_id=w.id AND er.status='working') THEN 'working' ELSE w.status END AS public_status,
 (EXISTS(SELECT 1 FROM runs ar WHERE ar.project_id=w.project_id AND ar.worker_id=w.id AND ar.task_id IS NULL AND ar.status IN ('starting','running')) OR EXISTS(SELECT 1 FROM external_test_runs er WHERE er.project_id=w.project_id AND er.worker_id=w.id AND er.task_id IS NULL AND er.status='working')) AS active_conversation,
 COALESCE((SELECT t.title FROM runs ar JOIN tasks t ON t.project_id=ar.project_id AND t.id=ar.task_id WHERE ar.project_id=w.project_id AND ar.worker_id=w.id AND ar.status IN ('starting','running') ORDER BY ar.created_at DESC LIMIT 1),(SELECT t.title FROM external_test_runs er JOIN tasks t ON t.project_id=er.project_id AND t.id=er.task_id WHERE er.project_id=w.project_id AND er.worker_id=w.id AND er.status='working' ORDER BY er.created_at DESC LIMIT 1)) AS active_task_title`;
export class OfficeStore {
  constructor(public readonly db: D1Database, public readonly ownerId: string) {}
  statement(sql: string, values: unknown[] = []) { return this.db.prepare(sql).bind(...values); }
  async first(sql: string, values: unknown[] = []) { return this.statement(sql, values).first<Row>(); }
  async all(sql: string, values: unknown[] = []) { return (await this.statement(sql, values).all<Row>()).results ?? []; }
  async exec(sql: string, values: unknown[] = []) { return this.statement(sql, values).run(); }
  async project(id: string): Promise<Project> {
    const row = await this.first(`${projectSelect} WHERE p.id=? AND p.owner_id=?`, [id, this.ownerId]);
    if (!row) throw new ApiFault(404, 'not_found', 'Office not found.');
    return projectFromRow(row);
  }
  async projects() { return (await this.all(`${projectSelect} WHERE p.owner_id=? ORDER BY p.created_at DESC, p.id`, [this.ownerId])).map(projectFromRow); }
  async isTestOffice(projectId: string) { return !!await this.first('SELECT e.project_id FROM external_test_offices e JOIN projects p ON p.id=e.project_id AND p.owner_id=e.owner_id WHERE e.project_id=? AND p.owner_id=?', [projectId, this.ownerId]); }
  async collection(table: 'tasks' | 'approvals' | 'activity' | 'files' | 'runs', projectId: string, limit = 200) {
    if (table === 'activity') return this.all(`SELECT x.*,t.title AS run_task_title FROM activity x JOIN projects p ON p.id=x.project_id LEFT JOIN runs r ON r.id=substr(x.id,1,36) AND r.project_id=x.project_id AND x.id IN (r.id || ':requested',r.id || ':finished') LEFT JOIN tasks t ON t.id=r.task_id AND t.project_id=r.project_id WHERE x.project_id=? AND p.owner_id=? ORDER BY x.created_at DESC,x.id DESC LIMIT ?`, [projectId, this.ownerId, limit]);
    const tieBreaker = table === 'runs' ? 'rowid' : 'id';
    return this.all(`SELECT x.* FROM ${table} x JOIN projects p ON p.id=x.project_id WHERE x.project_id=? AND p.owner_id=? ORDER BY x.created_at DESC, x.${tieBreaker} DESC LIMIT ?`, [projectId, this.ownerId, limit]);
  }
  async actionableCollection(table: 'tasks' | 'approvals' | 'runs', projectId: string, historyLimit = 200) {
    // A large reviewed/completed history must never push an unresolved item out
    // of the owner's only task and approval queue. Bound history separately;
    // latest worker diagnostics also survive it, including paused workers.
    const actionable = table === 'approvals' ? "status='pending'" : table === 'runs' ? "status IN ('starting','running')" : "status IN ('queued','running','needs_approval')";
    // Preserve the same equal-timestamp order as per-worker latest diagnostics
    // and Manager readiness. Random run IDs do not indicate insertion order.
    const tieBreaker = table === 'runs' ? 'rowid' : 'id';
    // The diagnostic set belongs to this fixed owner/project, independently of
    // each history row. Correlating it to x/p makes SQLite repeat every worker's
    // latest-run lookup for every run, even though those scope values are equal.
    const diagnostic = table === 'runs' ? ` OR x.id IN (SELECT latest.id FROM workers w JOIN projects wp ON wp.id=w.project_id JOIN runs latest ON latest.id=(SELECT newest.id FROM runs newest WHERE newest.project_id=w.project_id AND newest.worker_id=w.id ORDER BY newest.created_at DESC,newest.rowid DESC LIMIT 1) AND latest.project_id=w.project_id AND latest.worker_id=w.id WHERE w.project_id=? AND wp.owner_id=? AND (w.status='error' OR latest.status IN ('failed','cancelled') OR (latest.status='completed' AND instr(latest.error,?)=1)))` : '';
    return this.all(`SELECT x.* FROM ${table} x JOIN projects p ON p.id=x.project_id WHERE x.project_id=? AND p.owner_id=? AND (x.${actionable}${diagnostic} OR x.id IN (SELECT h.id FROM ${table} h JOIN projects hp ON hp.id=h.project_id WHERE h.project_id=? AND hp.owner_id=? AND NOT (h.${actionable}) ORDER BY h.created_at DESC,h.${tieBreaker} DESC LIMIT ?)) ORDER BY CASE WHEN x.${actionable} THEN 0 ELSE 1 END,x.created_at DESC,x.${tieBreaker} DESC`, [projectId, this.ownerId, ...(table === 'runs' ? [projectId, this.ownerId, OUTPUT_INCOMPLETE_PREFIX] : []), projectId, this.ownerId, historyLimit]);
  }
  async workers(projectId: string) { return (await this.all(`SELECT w.*, ${workerRunSummary}, c.provider FROM workers w JOIN projects p ON p.id=w.project_id LEFT JOIN provider_connections c ON c.id=w.connection_id AND c.owner_id=p.owner_id WHERE w.project_id=? AND p.owner_id=? ORDER BY w.is_manager DESC, w.created_at, w.id`, [projectId, this.ownerId])).map(workerFromRow); }
  async worker(projectId: string, id: string) {
    const row = await this.first(`SELECT w.*, ${workerRunSummary}, c.provider FROM workers w JOIN projects p ON p.id=w.project_id LEFT JOIN provider_connections c ON c.id=w.connection_id AND c.owner_id=p.owner_id WHERE w.id=? AND w.project_id=? AND p.owner_id=?`, [id, projectId, this.ownerId]);
    if (!row) throw new ApiFault(404, 'not_found', 'Worker not found in this office.');
    return workerFromRow(row);
  }
  async task(projectId: string, id: string) {
    const row = await this.first(`SELECT t.* FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=? AND t.project_id=? AND p.owner_id=?`, [id, projectId, this.ownerId]);
    if (!row) throw new ApiFault(404, 'not_found', 'Task not found in this office.');
    return taskFromRow(row);
  }
  async approval(projectId: string, id: string) {
    const row = await this.first(`SELECT a.* FROM approvals a JOIN projects p ON p.id=a.project_id WHERE a.id=? AND a.project_id=? AND p.owner_id=?`, [id, projectId, this.ownerId]);
    if (!row) throw new ApiFault(404, 'not_found', 'Approval not found in this office.');
    return row;
  }
  async run(projectId: string, id: string) {
    const row = await this.first(`SELECT r.* FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.project_id=? AND p.owner_id=?`, [id, projectId, this.ownerId]);
    if (!row) throw new ApiFault(404, 'not_found', 'Run not found in this office.');
    return row;
  }
  async messages(projectId: string, workerId: string, limit = 200, excludeGeneratedBriefings = false) {
    // Generated briefings are historical snapshots, not conversation context.
    // Older snapshots may also contain private worker labels; retain them in
    // the owner's visible history without sending them back to a model.
    const briefingJoin = excludeGeneratedBriefings ? 'LEFT JOIN runs context_run ON context_run.id=m.run_id AND context_run.project_id=m.project_id AND context_run.worker_id=m.worker_id' : '';
    const briefingFilter = excludeGeneratedBriefings ? "AND (context_run.request_id IS NULL OR substr(context_run.request_id,1,9)<>'briefing:')" : '';
    const rows = await this.all(`SELECT m.* FROM messages m JOIN projects p ON p.id=m.project_id ${briefingJoin} WHERE m.project_id=? AND m.worker_id=? AND p.owner_id=? ${briefingFilter} ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`, [projectId, workerId, this.ownerId, limit]);
    return rows.reverse().map(messageFromRow);
  }
  async memory(projectId: string): Promise<ProjectMemory> {
    const row = await this.first(`SELECT m.* FROM project_memory m JOIN projects p ON p.id=m.project_id WHERE m.project_id=? AND p.owner_id=?`, [projectId, this.ownerId]);
    return row ? { content: str(row, 'content'), updatedAt: nullable(row, 'updated_at') } : { content: '', updatedAt: null };
  }
  async file(projectId: string, id: string) {
    const row = await this.first(`SELECT f.* FROM files f JOIN projects p ON p.id=f.project_id WHERE f.id=? AND f.project_id=? AND p.owner_id=?`, [id, projectId, this.ownerId]);
    if (!row) throw new ApiFault(404, 'not_found', 'File not found in this office.');
    return row;
  }
  async connection(id: string) {
    const row = await this.first('SELECT * FROM provider_connections WHERE id=? AND owner_id=?', [id, this.ownerId]);
    if (!row) throw new ApiFault(404, 'not_found', 'Provider connection not found.');
    return row;
  }
  async connections() { return (await this.all('SELECT * FROM provider_connections WHERE owner_id=? ORDER BY created_at DESC, id', [this.ownerId])).map(connectionFromRow); }
  reconcileWorkerStatement(projectId: string, workerId: string | null, guard?: { sql: string; values: unknown[] }) {
    // Run in the same batch as approval decisions/invalidation and terminal
    // results. Active provider state and the owner's pause take precedence.
    return this.statement(`UPDATE workers SET status=CASE WHEN status='paused' THEN 'paused' WHEN EXISTS(SELECT 1 FROM approvals a WHERE a.project_id=workers.project_id AND a.worker_id=workers.id AND a.status='pending') THEN 'waiting_approval' WHEN (SELECT er.status FROM external_test_runs er WHERE er.project_id=workers.project_id AND er.worker_id=workers.id ORDER BY er.created_at DESC,er.rowid DESC LIMIT 1) IN ('failed','expired') THEN 'error' WHEN (SELECT r.status FROM runs r WHERE r.project_id=workers.project_id AND r.worker_id=workers.id ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1)='failed' THEN 'error' ELSE 'idle' END,current_task=NULL WHERE id=? AND project_id=? AND NOT EXISTS(SELECT 1 FROM runs r WHERE r.project_id=workers.project_id AND r.worker_id=workers.id AND r.status IN ('starting','running')) AND NOT EXISTS(SELECT 1 FROM external_test_runs er WHERE er.project_id=workers.project_id AND er.worker_id=workers.id AND er.status='working') AND EXISTS(SELECT 1 FROM projects p WHERE p.id=workers.project_id AND p.owner_id=?)${guard ? ` AND (${guard.sql})` : ''}`, [workerId, projectId, this.ownerId, ...(guard?.values ?? [])]);
  }
  activityStatement(projectId: string, workerId: string | null, kind: string, title: string, detail = '') {
    return this.statement(`INSERT INTO activity (id,project_id,worker_id,kind,title,detail,created_at) SELECT ?,p.id,?,?,?,?,? FROM projects p WHERE p.id=? AND p.owner_id=?`, [identifier(), workerId, kind, title, detail, stamp(), projectId, this.ownerId]);
  }
  async activity(projectId: string, workerId: string | null, kind: string, title: string, detail = '') { await this.activityStatement(projectId, workerId, kind, title, detail).run(); }
}
