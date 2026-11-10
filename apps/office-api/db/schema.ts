import { sql } from 'drizzle-orm';
import { type AnySQLiteColumn, check, foreignKey, index, integer, sqliteTable, text, unique, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  goal: text('goal').notNull().default(''),
  theme: text('theme').notNull().default('sage'),
  repositoryUrl: text('repository_url'),
  categoriesJson: text('categories_json').notNull().default('[]'),
  archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
}, (table) => [
  index('projects_owner_updated_idx').on(table.ownerId, table.updatedAt),
  check('projects_name_length', sql`length(${table.name}) BETWEEN 1 AND 160`),
  check('projects_owner_length', sql`length(${table.ownerId}) BETWEEN 1 AND 255`),
  check('projects_archived_boolean', sql`${table.archived} IN (0, 1)`),
  check('projects_categories_json', sql`json_valid(${table.categoriesJson}) AND json_type(${table.categoriesJson}) = 'array' AND json_array_length(${table.categoriesJson}) <= 8`),
]);

export const providerConnections = sqliteTable('provider_connections', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  name: text('name').notNull(),
  provider: text('provider', { enum: ['openai', 'anthropic', 'gemini'] }).notNull(),
  encryptedKey: text('encrypted_key').notNull(),
  status: text('status', { enum: ['connected', 'error'] }).notNull(),
  modelsJson: text('models_json').notNull().default('[]'),
  createdAt: text('created_at').notNull().default(now),
}, (table) => [
  index('provider_connections_owner_idx').on(table.ownerId),
  check('provider_connections_provider_valid', sql`${table.provider} IN ('openai', 'anthropic', 'gemini')`),
  check('provider_connections_status_valid', sql`${table.status} IN ('connected', 'error')`),
  check('provider_connections_name_length', sql`length(${table.name}) BETWEEN 1 AND 160`),
  check('provider_connections_ciphertext_length', sql`length(${table.encryptedKey}) BETWEEN 1 AND 65536`),
  check('provider_connections_models_json', sql`json_valid(${table.modelsJson}) AND json_type(${table.modelsJson}) = 'array' AND length(${table.modelsJson}) <= 65536`),
]);

export const workers = sqliteTable('workers', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  role: text('role').notNull(),
  jobTitle: text('job_title').notNull().default(''),
  department: text('department').notNull().default(''),
  reportingManagerId: text('reporting_manager_id').references((): AnySQLiteColumn => workers.id),
  workspace: text('workspace').notNull().default(''),
  instructions: text('instructions').notNull().default(''),
  connectionId: text('connection_id').references(() => providerConnections.id, { onDelete: 'set null' }),
  runtime: text('runtime', { enum: ['chat', 'codex', 'claude-managed'] }).notNull().default('chat'),
  model: text('model').notNull().default(''),
  color: text('color').notNull().default('#8580d8'),
  avatar: integer('avatar').notNull().default(0),
  isManager: integer('is_manager', { mode: 'boolean' }).notNull().default(false),
  status: text('status', { enum: ['idle', 'working', 'waiting_approval', 'paused', 'error'] }).notNull().default('idle'),
  currentTask: text('current_task'),
  createdAt: text('created_at').notNull().default(now),
}, (table) => [
  unique('workers_project_id_unique').on(table.projectId, table.id),
  uniqueIndex('workers_one_manager_per_project').on(table.projectId).where(sql`${table.isManager} = 1`),
  uniqueIndex('workers_workspace_unique').on(table.projectId, table.workspace).where(sql`${table.workspace} <> ''`),
  index('workers_project_idx').on(table.projectId),
  index('workers_connection_idx').on(table.connectionId),
  check('workers_name_length', sql`length(${table.name}) BETWEEN 1 AND 160`),
  check('workers_runtime_valid', sql`${table.runtime} IN ('chat', 'codex', 'claude-managed')`),
  check('workers_status_valid', sql`${table.status} IN ('idle', 'working', 'waiting_approval', 'paused', 'error')`),
  check('workers_manager_boolean', sql`${table.isManager} IN (0, 1)`),
  check('workers_avatar_range', sql`${table.avatar} BETWEEN 0 AND 255`),
  check('workers_job_title_length', sql`length(${table.jobTitle}) <= 100`),
  check('workers_department_length', sql`length(${table.department}) <= 100`),
  check('workers_workspace_length', sql`length(${table.workspace}) <= 100`),
]);

export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  workerId: text('worker_id'),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  status: text('status', { enum: ['queued', 'running', 'needs_approval', 'done', 'failed'] }).notNull().default('queued'),
  requiresApproval: integer('requires_approval', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
}, (table) => [
  unique('tasks_project_id_unique').on(table.projectId, table.id),
  foreignKey({ columns: [table.projectId, table.workerId], foreignColumns: [workers.projectId, workers.id] }),
  index('tasks_project_status_idx').on(table.projectId, table.status),
  check('tasks_title_length', sql`length(${table.title}) BETWEEN 1 AND 240`),
  check('tasks_status_valid', sql`${table.status} IN ('queued', 'running', 'needs_approval', 'done', 'failed')`),
  check('tasks_approval_boolean', sql`${table.requiresApproval} IN (0, 1)`),
]);

export const runs = sqliteTable('runs', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  workerId: text('worker_id').notNull(),
  taskId: text('task_id'),
  connectionId: text('connection_id').references(() => providerConnections.id, { onDelete: 'set null' }),
  requestId: text('request_id').notNull(),
  provider: text('provider', { enum: ['openai', 'anthropic', 'gemini'] }).notNull(),
  runtime: text('runtime', { enum: ['chat', 'codex', 'claude-managed'] }).notNull(),
  model: text('model').notNull(),
  providerSessionId: text('provider_session_id'),
  cursor: text('cursor'),
  lastPolledAt: text('last_polled_at'),
  status: text('status', { enum: ['starting', 'running', 'completed', 'failed', 'cancelled'] }).notNull().default('starting'),
  output: text('output').notNull().default(''),
  error: text('error'),
  createdAt: text('created_at').notNull().default(now),
  finishedAt: text('finished_at'),
}, (table) => [
  unique('runs_project_id_unique').on(table.projectId, table.id),
  unique('runs_project_worker_id_unique').on(table.projectId, table.workerId, table.id),
  unique('runs_request_unique').on(table.projectId, table.workerId, table.requestId),
  uniqueIndex('runs_one_active_per_worker').on(table.projectId, table.workerId).where(sql`${table.status} IN ('starting', 'running')`),
  uniqueIndex('runs_one_active_per_task').on(table.projectId, table.taskId).where(sql`${table.taskId} IS NOT NULL AND ${table.status} IN ('starting', 'running')`),
  foreignKey({ columns: [table.projectId, table.workerId], foreignColumns: [workers.projectId, workers.id] }),
  foreignKey({ columns: [table.projectId, table.taskId], foreignColumns: [tasks.projectId, tasks.id] }),
  index('runs_project_status_idx').on(table.projectId, table.status),
  check('runs_request_length', sql`length(${table.requestId}) BETWEEN 1 AND 128`),
  check('runs_provider_valid', sql`${table.provider} IN ('openai', 'anthropic', 'gemini')`),
  check('runs_runtime_valid', sql`${table.runtime} IN ('chat', 'codex', 'claude-managed')`),
  check('runs_status_valid', sql`${table.status} IN ('starting', 'running', 'completed', 'failed', 'cancelled')`),
  check('runs_terminal_time', sql`(${table.status} IN ('completed', 'failed', 'cancelled')) = (${table.finishedAt} IS NOT NULL)`),
]);

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  workerId: text('worker_id').notNull(),
  role: text('role', { enum: ['user', 'assistant', 'system'] }).notNull(),
  content: text('content').notNull(),
  runId: text('run_id'),
  createdAt: text('created_at').notNull().default(now),
}, (table) => [
  foreignKey({ columns: [table.projectId, table.workerId], foreignColumns: [workers.projectId, workers.id] }),
  foreignKey({ columns: [table.projectId, table.workerId, table.runId], foreignColumns: [runs.projectId, runs.workerId, runs.id] }),
  index('messages_worker_time_idx').on(table.projectId, table.workerId, table.createdAt),
  uniqueIndex('messages_assistant_run_unique').on(table.runId).where(sql`${table.role} = 'assistant' AND ${table.runId} IS NOT NULL`),
  check('messages_role_valid', sql`${table.role} IN ('user', 'assistant', 'system')`),
  check('messages_content_bound', sql`length(CAST(${table.content} AS BLOB)) <= 262144`),
]);

export const approvals = sqliteTable('approvals', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  taskId: text('task_id').notNull(),
  workerId: text('worker_id'),
  title: text('title').notNull(),
  description: text('description').notNull(),
  proposalHash: text('proposal_hash').notNull(),
  status: text('status', { enum: ['pending', 'approved', 'rejected'] }).notNull().default('pending'),
  createdAt: text('created_at').notNull().default(now),
  decidedAt: text('decided_at'),
  consumedRunId: text('consumed_run_id'),
}, (table) => [
  unique('approvals_project_id_unique').on(table.projectId, table.id),
  foreignKey({ columns: [table.projectId, table.taskId], foreignColumns: [tasks.projectId, tasks.id] }),
  foreignKey({ columns: [table.projectId, table.workerId], foreignColumns: [workers.projectId, workers.id] }),
  foreignKey({ columns: [table.projectId, table.consumedRunId], foreignColumns: [runs.projectId, runs.id] }),
  index('approvals_project_status_idx').on(table.projectId, table.status),
  check('approvals_status_valid', sql`${table.status} IN ('pending', 'approved', 'rejected')`),
  check('approvals_hash_valid', sql`length(${table.proposalHash}) = 64 AND ${table.proposalHash} NOT GLOB '*[^0-9a-f]*'`),
  check('approvals_decision_time', sql`(${table.status} = 'pending') = (${table.decidedAt} IS NULL)`),
]);

export const projectMemory = sqliteTable('project_memory', {
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  content: text('content').notNull().default(''),
  updatedAt: text('updated_at').notNull().default(now),
}, (table) => [check('project_memory_content_bound', sql`length(CAST(${table.content} AS BLOB)) <= 131072`)]);

export const files = sqliteTable('files', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  mimeType: text('mime_type').notNull().default('text/plain'),
  content: text('content').notNull(),
  size: integer('size').notNull(),
  createdAt: text('created_at').notNull().default(now),
}, (table) => [
  unique('files_project_id_unique').on(table.projectId, table.id),
  index('files_project_idx').on(table.projectId),
  check('files_name_bound', sql`length(${table.name}) BETWEEN 1 AND 255`),
  check('files_size_bound', sql`${table.size} BETWEEN 0 AND 262144 AND ${table.size} = length(CAST(${table.content} AS BLOB))`),
]);

export const activity = sqliteTable('activity', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  workerId: text('worker_id'),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  detail: text('detail').notNull().default(''),
  createdAt: text('created_at').notNull().default(now),
}, (table) => [
  foreignKey({ columns: [table.projectId, table.workerId], foreignColumns: [workers.projectId, workers.id] }),
  index('activity_project_time_idx').on(table.projectId, table.createdAt),
  check('activity_title_bound', sql`length(${table.title}) BETWEEN 1 AND 240`),
  check('activity_detail_bound', sql`length(${table.detail}) <= 8192`),
]);

export const projectResults = sqliteTable('project_results', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  kind: text('kind', { enum: ['website', 'code', 'document', 'report', 'other'] }).notNull(),
  status: text('status', { enum: ['draft', 'ready_for_review', 'changes_requested', 'accepted'] }).notNull().default('draft'),
  summary: text('summary').notNull().default(''),
  content: text('content').notNull().default(''),
  url: text('url'),
  workerId: text('worker_id'),
  taskId: text('task_id'),
  runId: text('run_id'),
  fileId: text('file_id'),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
}, (table) => [
  unique('project_results_project_id_unique').on(table.projectId, table.id),
  foreignKey({ columns: [table.projectId, table.workerId], foreignColumns: [workers.projectId, workers.id] }),
  foreignKey({ columns: [table.projectId, table.taskId], foreignColumns: [tasks.projectId, tasks.id] }),
  foreignKey({ columns: [table.projectId, table.workerId, table.runId], foreignColumns: [runs.projectId, runs.workerId, runs.id] }),
  foreignKey({ columns: [table.projectId, table.fileId], foreignColumns: [files.projectId, files.id] }),
  index('project_results_project_updated_idx').on(table.projectId, table.updatedAt),
  check('project_results_title_length', sql`length(${table.title}) BETWEEN 1 AND 160`),
  check('project_results_kind_valid', sql`${table.kind} IN ('website', 'code', 'document', 'report', 'other')`),
  check('project_results_status_valid', sql`${table.status} IN ('draft', 'ready_for_review', 'changes_requested', 'accepted')`),
  check('project_results_summary_bound', sql`length(CAST(${table.summary} AS BLOB)) <= 8000`),
  check('project_results_content_bound', sql`length(CAST(${table.content} AS BLOB)) <= 80000`),
  check('project_results_url_bound', sql`${table.url} IS NULL OR length(${table.url}) <= 4096`),
  check('project_results_website_url_required', sql`${table.kind} <> 'website' OR (${table.url} IS NOT NULL AND ${table.url} LIKE 'https://%')`),
  check('project_results_run_worker_required', sql`${table.runId} IS NULL OR ${table.workerId} IS NOT NULL`),
]);

export const resultFeedback = sqliteTable('result_feedback', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  resultId: text('result_id').notNull(),
  content: text('content').notNull(),
  createdAt: text('created_at').notNull().default(now),
}, (table) => [
  foreignKey({ columns: [table.projectId, table.resultId], foreignColumns: [projectResults.projectId, projectResults.id], name: 'result_feedback_result_fk' }).onDelete('cascade'),
  index('result_feedback_project_time_idx').on(table.projectId, table.createdAt),
  check('result_feedback_content_bound', sql`length(CAST(${table.content} AS BLOB)) BETWEEN 1 AND 8000`),
]);
