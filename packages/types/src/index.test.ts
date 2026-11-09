import { describe, expect, it } from 'vitest';
import { commandEnvelopeSchema, commandResultSchema, heartbeatSchema, jsonValueSchema, logBatchSchema } from './index.js';

const id = '533bf953-d6fe-40cb-8794-a178d8ebfe6d';
const heartbeat = {
  protocolVersion: 1,
  sentAt: '2026-01-01T00:00:00Z',
  health: 'healthy',
  runtimeVersion: '0.1.0',
  agentVersion: '0.1.0',
};

describe('installation wire boundaries', () => {
  it('rejects a body-supplied identity and unknown protocol versions', () => {
    expect(heartbeatSchema.safeParse(heartbeat).success).toBe(true);
    expect(heartbeatSchema.safeParse({ ...heartbeat, installationId: id }).success).toBe(false);
    expect(heartbeatSchema.safeParse({ ...heartbeat, protocolVersion: 2 }).success).toBe(false);
    const machine = { computerName: 'host', operatingSystem: 'Linux', platform: 'linux', architecture: 'x64', ipAddresses: ['192.0.2.1', '2001:db8::1'] };
    expect(heartbeatSchema.safeParse({ ...heartbeat, machine }).success).toBe(true);
    expect(heartbeatSchema.safeParse({ ...heartbeat, machine: { ...machine, ipAddresses: ['not-an-address'] } }).success).toBe(false);
  });
  it('bounds nested JSON and log batches before ingestion', () => {
    expect(jsonValueSchema.safeParse({ name: 'valid', flags: [1, true, null] }).success).toBe(true);
    expect(jsonValueSchema.safeParse({ value: Infinity }).success).toBe(false);
    expect(jsonValueSchema.safeParse({ value: 'a'.repeat(8_193) }).success).toBe(false);
    const cycle: Record<string, unknown> = {};
    cycle['next'] = cycle;
    expect(jsonValueSchema.safeParse(cycle).success).toBe(false);
    expect(logBatchSchema.safeParse({ protocolVersion: 1, events: [] }).success).toBe(false);
  });
  it('rejects leases beyond command expiry and contradictory results', () => {
    const envelope = {
      protocolVersion: 1, commandId: id, attemptNumber: 1, leaseId: id, idempotencyKey: 'stable-operation-id',
      type: 'inventory.refresh', payload: {}, createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2026-01-01T01:00:00Z', leaseExpiresAt: '2026-01-01T02:00:00Z',
    };
    expect(commandEnvelopeSchema.safeParse(envelope).success).toBe(false);
    expect(commandEnvelopeSchema.safeParse({ ...envelope, leaseId: undefined }).success).toBe(false);
    expect(commandEnvelopeSchema.safeParse({ ...envelope, attemptNumber: 0 }).success).toBe(false);
    expect(commandEnvelopeSchema.safeParse({ ...envelope, leaseExpiresAt: '2026-01-01T00:01:00Z' }).success).toBe(true);
    expect(commandResultSchema.safeParse({ protocolVersion: 1, commandId: id, attemptNumber: 1, leaseId: id,
      finishedAt: '2026-01-01T00:01:00Z', status: 'failed' }).success).toBe(false);
    expect(commandResultSchema.safeParse({ protocolVersion: 1, commandId: id, attemptNumber: 1, leaseId: id,
      finishedAt: '2026-01-01T00:01:00Z', status: 'succeeded', error: 'contradiction' }).success).toBe(false);
  });
});
