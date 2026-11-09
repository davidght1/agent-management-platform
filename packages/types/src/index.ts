import { z } from 'zod';

/** Wire contracts are deliberately strict and installation identity comes from authentication. */
export const PROTOCOL_VERSION = 1 as const;
export const protocolVersionSchema = z.literal(PROTOCOL_VERSION);
export const agentStatusSchema = z.enum(['Online', 'Offline', 'Error', 'Disabled']);
export type AgentStatus = z.infer<typeof agentStatusSchema>;
export const severitySchema = z.enum(['debug', 'info', 'warn', 'error', 'fatal']);
export const platformSchema = z.enum(['windows', 'linux']);
export type Platform = z.infer<typeof platformSchema>;

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** Bound nested user data before a module validates its own application schema. */
function isBoundedJson(value: unknown): value is JsonValue {
  const queue: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let visited = 0;
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current || ++visited > 2_048 || current.depth > 12) return false;
    const item = current.value;
    if (item === null || typeof item === 'boolean') continue;
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) return false;
      continue;
    }
    if (typeof item === 'string') {
      if (item.length > 8_192) return false;
      continue;
    }
    if (typeof item !== 'object') return false;
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false;
    const entries = Object.entries(item);
    if (entries.length > 256) return false;
    for (const [key, child] of entries) {
      if (key.length > 128 || ['__proto__', 'prototype', 'constructor'].includes(key)) return false;
      queue.push({ value: child, depth: current.depth + 1 });
    }
  }
  return true;
}

export const jsonValueSchema = z.custom<JsonValue>(isBoundedJson, 'Expected bounded JSON data');
export const jsonObjectSchema = z.custom<JsonObject>(
  (value) => isBoundedJson(value) && value !== null && typeof value === 'object' && !Array.isArray(value),
  'Expected a bounded JSON object',
);
export const typeKeySchema = z.string().min(1).max(80).regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/);
export const versionSchema = z.string().min(1).max(80);
export const machineInformationSchema = z.object({
  computerName: z.string().min(1).max(255),
  operatingSystem: z.string().min(1).max(255),
  platform: platformSchema,
  architecture: z.string().min(1).max(40),
  ipAddresses: z.array(z.union([z.ipv4(), z.ipv6()])).max(32),
}).strict();

export const heartbeatSchema = z.object({
  protocolVersion: protocolVersionSchema,
  sentAt: z.string().datetime({ offset: true }),
  health: z.enum(['healthy', 'error']),
  runtimeVersion: versionSchema,
  agentVersion: versionSchema,
  machine: machineInformationSchema.optional(),
}).strict();
export type Heartbeat = z.infer<typeof heartbeatSchema>;

export const logEventSchema = z.object({
  eventId: z.string().uuid(),
  occurredAt: z.string().datetime({ offset: true }),
  severity: severitySchema,
  message: z.string().max(8_192),
  metadata: jsonObjectSchema.default({}),
}).strict();
export const logBatchSchema = z.object({
  protocolVersion: protocolVersionSchema,
  events: z.array(logEventSchema).min(1).max(100),
}).strict();
export type LogBatch = z.infer<typeof logBatchSchema>;

// References identify secret-manager entries. Values are never part of versioned configuration.
export const secretReferenceSchema = z.string().min(1).max(512).regex(/^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/);
export const configurationSchema = z.object({
  protocolVersion: protocolVersionSchema,
  revision: z.number().int().positive(),
  typeKey: typeKeySchema,
  typeVersion: versionSchema,
  enabled: z.boolean(),
  instructions: z.string().max(65_536),
  configuration: jsonObjectSchema,
  secretReferences: z.record(z.string().regex(/^[A-Z_][A-Z0-9_]{0,127}$/), secretReferenceSchema)
    .refine((entries) => Object.keys(entries).length <= 64, 'Too many secret references'),
}).strict();
export type AgentConfiguration = z.infer<typeof configurationSchema>;

export const commandEnvelopeSchema = z.object({
  protocolVersion: protocolVersionSchema,
  commandId: z.string().uuid(),
  attemptNumber: z.number().int().positive(),
  leaseId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(128),
  type: typeKeySchema,
  payload: jsonObjectSchema,
  createdAt: z.string().datetime({ offset: true }),
  expiresAt: z.string().datetime({ offset: true }),
  leaseExpiresAt: z.string().datetime({ offset: true }),
}).strict().superRefine((command, context) => {
  if (Date.parse(command.expiresAt) <= Date.parse(command.createdAt)) {
    context.addIssue({ code: 'custom', path: ['expiresAt'], message: 'Expiry must follow creation' });
  }
  if (Date.parse(command.leaseExpiresAt) <= Date.parse(command.createdAt)) {
    context.addIssue({ code: 'custom', path: ['leaseExpiresAt'], message: 'Lease must follow creation' });
  }
  if (Date.parse(command.leaseExpiresAt) > Date.parse(command.expiresAt)) {
    context.addIssue({ code: 'custom', path: ['leaseExpiresAt'], message: 'Lease must not exceed command expiry' });
  }
});
export type CommandEnvelope = z.infer<typeof commandEnvelopeSchema>;
export const commandResultSchema = z.object({
  protocolVersion: protocolVersionSchema,
  commandId: z.string().uuid(),
  attemptNumber: z.number().int().positive(),
  leaseId: z.string().uuid(),
  finishedAt: z.string().datetime({ offset: true }),
  status: z.enum(['succeeded', 'failed']),
  result: jsonObjectSchema.optional(),
  error: z.string().max(8_192).optional(),
}).strict().superRefine((result, context) => {
  if (result.status === 'failed' && !result.error) {
    context.addIssue({ code: 'custom', path: ['error'], message: 'Failure requires a sanitized error' });
  }
  if (result.status === 'succeeded' && result.error !== undefined) {
    context.addIssue({ code: 'custom', path: ['error'], message: 'Successful commands cannot carry errors' });
  }
});
export type CommandResult = z.infer<typeof commandResultSchema>;
