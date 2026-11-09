import { typeKeySchema, versionSchema, type AgentStatus, type Platform } from '@amp/types';
import type { ZodType } from 'zod';

export interface AgentTypeDefinition {
  readonly key: string;
  readonly version: string;
  readonly displayName: string;
  readonly platforms: readonly Platform[];
  readonly configurationSchema: ZodType<unknown>;
  readonly commands: Readonly<Record<string, ZodType<unknown>>>;
}

/** Registry is populated by explicitly installed modules, never arbitrary remote JavaScript. */
export class AgentTypeRegistry {
  readonly #definitions = new Map<string, AgentTypeDefinition>();

  register(definition: AgentTypeDefinition): void {
    typeKeySchema.parse(definition.key);
    versionSchema.parse(definition.version);
    if (!definition.displayName.trim()) throw new Error('Agent type requires a display name');
    if (this.#definitions.has(definition.key)) throw new Error(`Agent type already registered: ${definition.key}`);
    if (definition.platforms.length === 0 || definition.platforms.some((platform) => !['linux', 'windows'].includes(platform))) {
      throw new Error('Agent type requires supported platforms');
    }
    for (const command of Object.keys(definition.commands)) typeKeySchema.parse(command);
    this.#definitions.set(definition.key, Object.freeze({
      ...definition,
      platforms: Object.freeze([...definition.platforms]),
      commands: Object.freeze({ ...definition.commands }),
    }));
  }

  get(key: string): AgentTypeDefinition {
    const definition = this.#definitions.get(key);
    if (!definition) throw new Error(`Unknown agent type: ${key}`);
    return definition;
  }

  list(): readonly AgentTypeDefinition[] {
    return [...this.#definitions.values()];
  }

  validateConfiguration(key: string, input: unknown): unknown {
    return this.get(key).configurationSchema.parse(input);
  }

  validateCommand(key: string, command: string, payload: unknown): unknown {
    const schemas = this.get(key).commands;
    if (!Object.hasOwn(schemas, command)) throw new Error(`Unsupported command: ${command}`);
    return schemas[command]!.parse(payload);
  }
}

export interface InstallationHealth {
  enabled: boolean;
  lastHeartbeatAt: Date | null;
  health: 'healthy' | 'error';
}

/** Only server receive timestamps determine freshness; disabled always takes precedence. */
export function deriveInstallationStatus(
  installation: InstallationHealth,
  now = new Date(),
  offlineAfterMs = 90_000,
): AgentStatus {
  if (!Number.isFinite(offlineAfterMs) || offlineAfterMs <= 0 || !Number.isFinite(now.getTime())) {
    throw new Error('Status requires a valid clock and positive heartbeat timeout');
  }
  if (!installation.enabled) return 'Disabled';
  const lastSeen = installation.lastHeartbeatAt?.getTime();
  if (lastSeen === undefined || !Number.isFinite(lastSeen) || now.getTime() - lastSeen >= offlineAfterMs || lastSeen > now.getTime()) {
    return 'Offline';
  }
  return installation.health === 'error' ? 'Error' : 'Online';
}

const secretKey = /(?:password|passwd|secret|token|authorization|cookie|credential|privatekey|apikey)/i;

/** Defense in depth for structured metadata, not a sanitizer for arbitrary free text. */
export function redactSensitiveFields(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.slice(0, 256).map((item) => redactSensitiveFields(item, depth + 1));
  if (value !== null && typeof value === 'object') {
    const redacted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, item] of Object.entries(value).slice(0, 256)) {
      redacted[key] = secretKey.test(key.replace(/[^a-z0-9]/gi, ''))
        ? '[REDACTED]'
        : redactSensitiveFields(item, depth + 1);
    }
    return redacted;
  }
  return value;
}
