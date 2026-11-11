/** Local desktop capabilities; never returned by the hosted Site as if installed. */
export type DesktopProvider = 'codex' | 'claude-code' | 'ollama';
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
  status: 'downloading' | 'completed' | 'failed';
  completed: number;
  total: number;
  message: string;
}
export interface DesktopStatus {
  mode: 'desktop';
  platform: string;
  version: string;
  dataDirectory: string;
  providers: DesktopProviderStatus[];
  permissions: DesktopPermission[];
  downloads: DesktopModelDownload[];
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
}
