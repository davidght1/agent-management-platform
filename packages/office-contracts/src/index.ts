import type { DesktopTaskWorkflow, DesktopJobInfo, DesktopProvider, DesktopStatus, DesktopModelCatalogState, DesktopModelDescriptor } from './desktop.js';
export * from './desktop.js';

export type Provider = 'openai' | 'anthropic' | 'gemini' | 'ollama';
export type Runtime = 'chat' | 'codex' | 'claude-managed' | 'desktop-codex' | 'desktop-claude' | 'ollama';
export type WorkerStatus = 'idle' | 'working' | 'waiting_approval' | 'paused' | 'error';
export type TaskStatus = 'queued' | 'running' | 'needs_approval' | 'done' | 'failed';
export type RunStatus = 'starting' | 'running' | 'completed' | 'failed' | 'cancelled';
export type OfficeTemplate = 'blank' | 'log-monitor' | 'deployment' | 'inventory';
export interface User { id: string; name: string; email: string; }
export interface Project { id: string; name: string; description: string; goal: string; theme: string; categories: string[]; repositoryUrl: string | null; archived: boolean; createdAt: string; updatedAt: string; workerCount: number; departmentCount: number; runningCount: number; pendingApprovalCount: number; isTestOffice?: boolean; }
export interface Worker { id: string; projectId: string; name: string; role: string; jobTitle: string; department: string; reportingManagerId: string | null; workspace: string; instructions: string; connectionId: string | null; provider: Provider | null; runtime: Runtime; model: string; color: string; avatar: number; isManager: boolean; status: WorkerStatus; currentTask: string | null; createdAt: string; /** Actual API responses always include this; optional for older fixtures/readers. */ editRevision?: number; }
export interface Message { id: string; projectId: string; workerId: string; role: 'user' | 'assistant' | 'system'; content: string; runId: string | null; createdAt: string; }
export interface Task { buildWorkflow?: DesktopTaskWorkflow; id: string; projectId: string; workerId: string | null; title: string; description: string; status: TaskStatus; requiresApproval: boolean; createdAt: string; updatedAt: string; }
export interface TaskPatchRequest {
  title?: string;
  description?: string;
  workerId?: string | null;
  requiresApproval?: boolean;
  status?: 'queued' | 'done' | 'failed';
  /** Editors send the version they opened; optional for legacy partial API callers. */
  expectedUpdatedAt?: string;
}
export interface Activity { id: string; projectId: string; workerId: string | null; kind: string; title: string; detail: string; createdAt: string; }
export interface Approval { id: string; projectId: string; taskId: string; workerId: string | null; title: string; description: string; status: 'pending' | 'approved' | 'rejected'; createdAt: string; decidedAt: string | null; }
export interface ProjectFile { id: string; projectId: string; name: string; mimeType: string; size: number; createdAt: string; }
export interface ProjectMemory { content: string; updatedAt: string | null; }
export interface Run { id: string; projectId: string; workerId: string; taskId: string | null; status: RunStatus; provider: Provider; runtime: Runtime; model: string; providerSessionId: string | null; output: string; error: string | null; createdAt: string; finishedAt: string | null; executionSource?: 'provider-api' | 'desktop-codex' | 'desktop-claude' | 'ollama'; desktopJob?: DesktopJobInfo; }
export interface Connection { id: string; name: string; provider: Provider; status: 'connected' | 'error'; models: string[]; createdAt: string; authMode?: 'api-key' | 'subscription' | 'local'; desktopProvider?: DesktopProvider; modelCatalog?: DesktopModelCatalogState; modelDescriptors?: DesktopModelDescriptor[]; }
export interface ProjectDetail { project: Project; workers: Worker[]; tasks: Task[]; activity: Activity[]; memory: ProjectMemory; files: ProjectFile[]; approvals: Approval[]; runs: Run[]; externalTest?: { office: TestOfficeInfo; runs: ExternalTestRunView[] }; }
export interface ConnectionsResponse { connections: Connection[]; secretStorageReady: boolean; desktop?: DesktopStatus; }
export interface SendResponse { run: Run; messages: Message[]; }
export interface ApiError { error: { code: string; message: string; }; }
export interface NewProject { name: string; description?: string; goal?: string; theme?: string; categories?: string[]; repositoryUrl?: string; template?: OfficeTemplate; }
export interface NewWorker { name: string; role: string; jobTitle?: string; department?: string; reportingManagerId?: string | null; workspace?: string; status?: 'idle' | 'paused'; instructions?: string; connectionId?: string | null; runtime?: Runtime; model?: string; color?: string; avatar?: number; isManager?: boolean; }
export type WorkerPatchRequest = Partial<NewWorker> & { /** Editors send their captured revision; legacy partial callers may omit it. */ expectedEditRevision?: number; };
export type ResultKind = 'website' | 'code' | 'document' | 'report' | 'other';
export type ResultStatus = 'draft' | 'ready_for_review' | 'changes_requested' | 'accepted';
export interface ProjectResult { id: string; projectId: string; title: string; kind: ResultKind; status: ResultStatus; summary: string; content: string; url: string | null; workerId: string | null; taskId: string | null; runId: string | null; fileId: string | null; supersedesResultId?: string | null; replacementResultId?: string | null; supersededByResultId?: string | null; createdAt: string; updatedAt: string; }
export interface ResultFeedback { id: string; projectId: string; resultId: string; content: string; createdAt: string; }
export interface ResultsResponse { results: ProjectResult[]; feedback: ResultFeedback[]; }
/** Foreground assistance from an authenticated ChatGPT test session, not a provider API connection. */
export interface TestOfficeInfo { projectId: string; executionSource: 'chatgpt_assisted_test'; modelId: null; createdAt: string; closedAt: string | null; }
export type ExternalTestRunStatus = 'working' | 'completed' | 'failed' | 'cancelled' | 'expired';
/** Safe display metadata: lease proofs, input snapshots and hashes are never public fields. */
export interface ExternalTestRunView { id: string; projectId: string; workerId: string; taskId: string | null; approvalId: string | null; executionSource: 'chatgpt_assisted_test'; modelId: null; status: ExternalTestRunStatus; output: string; error: string | null; resultId: string | null; createdAt: string; finishedAt: string | null; leaseExpiresAt: string; }

export * from './local-models.js';

export * from './output-integrity.js';

export * from './single-file-html.js';
