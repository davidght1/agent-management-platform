import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AgentTypeRegistry, deriveInstallationStatus, redactSensitiveFields } from './index.js';

const now = new Date('2026-01-01T00:02:00Z');
const recent = new Date('2026-01-01T00:01:59Z');

describe('installation status', () => {
  it('uses server freshness, with disable overriding observed errors', () => {
    expect(deriveInstallationStatus({ enabled: false, health: 'error', lastHeartbeatAt: recent }, now)).toBe('Disabled');
    expect(deriveInstallationStatus({ enabled: true, health: 'error', lastHeartbeatAt: recent }, now)).toBe('Error');
    expect(deriveInstallationStatus({ enabled: true, health: 'healthy', lastHeartbeatAt: recent }, now)).toBe('Online');
    expect(deriveInstallationStatus({ enabled: true, health: 'error', lastHeartbeatAt: new Date(now.getTime() - 90_000) }, now)).toBe('Offline');
    expect(deriveInstallationStatus({ enabled: true, health: 'healthy', lastHeartbeatAt: null }, now)).toBe('Offline');
  });
  it('rejects invalid clocks and never labels invalid future receipts online', () => {
    expect(() => deriveInstallationStatus({ enabled: true, health: 'healthy', lastHeartbeatAt: recent }, now, 0)).toThrow();
    expect(deriveInstallationStatus({ enabled: true, health: 'healthy', lastHeartbeatAt: new Date(now.getTime() + 1) }, now)).toBe('Offline');
  });
});

describe('modular agent registry', () => {
  const definition = () => ({ key: 'inventory', version: '0.1.0', displayName: 'Inventory', platforms: ['linux'] as const,
    configurationSchema: z.object({ intervalSeconds: z.number().int().min(10) }).strict(),
    commands: { refresh: z.object({}).strict() },
  });
  it('rejects duplicate modules, unknown commands, and invalid configuration', () => {
    const registry = new AgentTypeRegistry();
    registry.register(definition());
    expect(() => registry.register(definition())).toThrow('already registered');
    expect(() => registry.validateConfiguration('inventory', { intervalSeconds: 1 })).toThrow();
    expect(registry.validateConfiguration('inventory', { intervalSeconds: 60 })).toEqual({ intervalSeconds: 60 });
    expect(() => registry.validateCommand('inventory', 'toString', {})).toThrow('Unsupported command');
    expect(() => registry.validateCommand('inventory', 'shell', {})).toThrow('Unsupported command');
    expect(registry.validateCommand('inventory', 'refresh', {})).toEqual({});
  });
  it('keeps caller mutations from adding registered commands', () => {
    const registry = new AgentTypeRegistry();
    const module = definition();
    registry.register(module);
    (module.commands as Record<string, unknown>)['shell'] = z.unknown();
    expect(() => registry.validateCommand('inventory', 'shell', {})).toThrow('Unsupported command');
  });
});

describe('structured metadata redaction', () => {
  it('redacts nested credential keys without modifying caller data', () => {
    const metadata = { nested: [{ API_KEY: 'secret-value', Authorization: 'Bearer value', count: 1 }], password: 'private' };
    expect(redactSensitiveFields(metadata)).toEqual({ nested: [{ API_KEY: '[REDACTED]', Authorization: '[REDACTED]', count: 1 }], password: '[REDACTED]' });
    expect(metadata.password).toBe('private');
  });
  it('documents that unlabelled free text cannot be made safe by key redaction', () => {
    expect(redactSensitiveFields({ message: 'caller must sanitize this' })).toEqual({ message: 'caller must sanitize this' });
  });
});
