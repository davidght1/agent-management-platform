/** Local desktop capabilities; never returned by the hosted Site as if installed. */
export type DesktopProvider = 'codex' | 'claude-code' | 'ollama';
export interface DesktopModelCatalogState {
  status: 'fresh' | 'stale' | 'unavailable';
  checkedAt?: string;
  incomplete?: boolean;
  message: string;
}
/** Labels reported by the connected runtime; not independent quality rankings. */
export interface DesktopModelDescriptor {
  id: string;
  displayName?: string;
  description?: string;
  isDefault?: boolean;
}
export interface DesktopLogin {
  id: string;
  provider: DesktopProvider;
  status: 'starting' | 'waiting' | 'completed' | 'failed';
  message: string;
  url?: string;
}
export interface DesktopProviderStatus {
  provider: DesktopProvider;
  installed: boolean;
  authenticated: boolean;
  requiresProviderApproval?: boolean;
  authMode: 'subscription' | 'api-key' | 'local' | 'none';
  status: 'missing' | 'signed-out' | 'ready' | 'error';
  models: string[];
  modelCatalog?: DesktopModelCatalogState;
  modelDescriptors?: DesktopModelDescriptor[];
  /** Physically installed local tags; may include weights without verified text chat. */
  installedModels?: string[];
  message: string;
  version?: string;
  /** Native provider-reported display identity, never a credential. */
  account?: string;
  login?: DesktopLogin;
}
export interface DesktopPermission {
  id: string;
  jobId: string;
  projectId?: string;
  workerId?: string;
  projectName?: string;
  workerName?: string;
  provider: DesktopProvider;
  kind: 'command' | 'file' | 'tool';
  title: string;
  description: string;
  command?: string;
  paths?: string[];
  createdAt: string;
}
export interface DesktopModelDownload {
  id: string;
  model: string;
  status: 'queued' | 'downloading' | 'completed' | 'failed' | 'cancelled';
  completed: number;
  total: number;
  message: string;
}
/** Local OS observations; disk refers to app data, not a custom Ollama model directory. */
export interface DesktopHardware {
  totalMemoryBytes: number;
  freeMemoryBytes: number;
  freeDiskBytes?: number;
  cpuCount: number;
  platform: string;
  arch: string;
  diskScope: 'app-data-volume';
}
export interface DesktopStatus {
  mode: 'desktop';
  platform: string;
  version: string;
  dataDirectory: string;
  hardware?: DesktopHardware;
  providers: DesktopProviderStatus[];
  permissions: DesktopPermission[];
  downloads: DesktopModelDownload[];
}

export interface DesktopMaintenanceSettings {
  autoCheck: boolean;
  autoRuntimeUpdates: boolean;
  autoModelUpdates: boolean;
  trackedModels: string[];
}
export interface DesktopOllamaEngineStatus {
  supported: boolean;
  mode: 'external' | 'managed';
  status: 'not-installed' | 'stopped' | 'starting' | 'ready' | 'downloading' | 'verifying' | 'installing' | 'waiting-idle' | 'failed';
  installedVersion?: string;
  latestVersion?: string;
  downloadBytes?: number;
  completedBytes?: number;
  /** Failed automatic setup attempts back off; explicit retry remains available. */
  updateRetryAt?: string;
  updateError?: string;
  lastCheckedAt?: string;
  message: string;
}
export interface DesktopModelUpdate {
  model: string;
  installedDigest?: string;
  latestDigest?: string;
  /** Failed pulls back off; cancelling pauses this exact tag for one hour. Explicit retry remains available. */
  updateRetryAt?: string;
  updateError?: string;
  state: 'current' | 'available' | 'queued' | 'updating' | 'failed' | 'not-installed' | 'unknown';
  message?: string;
}
export interface DesktopMaintenanceStatus {
  settings: DesktopMaintenanceSettings;
  engine: DesktopOllamaEngineStatus;
  models: DesktopModelUpdate[];
  checking: boolean;
  lastCheckedAt?: string;
  error?: string;
}
export interface DesktopJobInfo {
  id: string;
  provider: DesktopProvider;
  projectId: string;
  workerId: string;
  workDirectory: string;
  nativeSessionId?: string;
  processExitCode?: number;
  /** Native CLI or local model events, not an assertion every task was verified. */
  observations: string[];
  /** Enabled only by a server-owned, explicitly started local build workflow. */
  workspaceTools?: boolean;
  toolEvidence?: DesktopWorkspaceEvidence[];
  artifacts?: Array<{ path: string; content: string; sha256: string }>;
}

/** Desktop-derived delivery state; does not change a task's response status/version. */
export interface DesktopTaskWorkflow {
  id: string;
  status: 'idle' | 'running' | 'waiting_approval' | 'blocked' | 'interrupted' | 'ready_for_review' | 'failed' | 'cancelled';
  attempt: number;
  maxAttempts: number;
  stopPending: boolean;
  definitionChanged: boolean;
  resultStatus: 'draft' | 'ready_for_review' | 'changes_requested' | 'accepted' | null;
}

export interface DesktopWorkspaceEvidence {
  id: string;
  tool: string;
  path?: string;
  sourceSha256?: string;
  status: 'passed' | 'failed' | 'recorded' | 'denied';
  kind: 'file-read' | 'file-write' | 'file-list' | 'html-static' | 'html-browser';
  summary: string;
  createdAt: string;
  checks?: Array<{ name: string; passed: boolean; message?: string }>;
  browserSteps?: Array<{ action: 'click' | 'assert_visible'; selector: string } | { action: 'fill' | 'assert_value'; selector: string; value: string } | { action: 'assert_text'; selector: string; text: string }>;
}
