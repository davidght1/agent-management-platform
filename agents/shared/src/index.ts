import type { AgentConfiguration, CommandEnvelope, CommandResult, Heartbeat, LogBatch } from '@amp/types';

/** Credentials are injected privately into an implementation, never request bodies or logs. */
export interface AgentTransport {
  sendHeartbeat(heartbeat: Heartbeat, signal?: AbortSignal): Promise<void>;
  sendLogs(logs: LogBatch, signal?: AbortSignal): Promise<void>;
  getConfiguration(currentRevision?: number, signal?: AbortSignal): Promise<AgentConfiguration | null>;
  claimCommands(limit: number, signal?: AbortSignal): Promise<readonly CommandEnvelope[]>;
  /** Server must authenticate installation and verify the current unexpired command lease. */
  reportResult(result: CommandResult, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

/** Handler implementations must durably deduplicate idempotencyKey before side effects. */
export interface CommandHandler {
  readonly type: string;
  execute(command: CommandEnvelope, context: CommandContext): Promise<CommandResult>;
}

export interface CommandContext {
  signal: AbortSignal;
  configuration: AgentConfiguration;
  resolveSecret(reference: string): Promise<string>;
}

/** Polling and future WebSocket implementations share the same application-facing contract. */
export interface AgentRuntimeOptions {
  transport: AgentTransport;
  heartbeatIntervalMs: number;
  commandPollIntervalMs: number;
  handlers: readonly CommandHandler[];
}
