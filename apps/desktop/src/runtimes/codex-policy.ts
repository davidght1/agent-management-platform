import type { CodexRpc, RpcRecord } from './rpc.js';

const record = (value: unknown): RpcRecord => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RpcRecord : {};

/** Verified official 0.167 process-local feature gates, never a global config edit. */
export const codexDisabledFeatures = ['apps', 'plugins', 'hooks', 'mcp_connection_sharing', 'skill_mcp_dependency_install'] as const;
export const codexProcessArguments = ['app-server', ...codexDisabledFeatures.flatMap(feature => ['--disable', feature])];

/**
 * Only consume integration names and feature booleans. The native process owns
 * config/auth loading; its full config response must never leave this function.
 */
export async function codexScopedConfiguration(rpc: Pick<CodexRpc, 'request'>, cwd: string): Promise<RpcRecord> {
  const response = await rpc.request('config/read', { cwd, includeLayers: false });
  const configuration = record(response.config), servers = configuration.mcp_servers;
  const features = record(configuration.features);
  if (servers === null || typeof servers !== 'object' || Array.isArray(servers) || codexDisabledFeatures.some(feature => features[feature] !== false)) throw new Error('The native integration policy could not be verified.');
  const names = Object.keys(servers);
  if (names.length > 200 || names.some(name => !name || name.length > 300)) throw new Error('The native integration inventory is invalid.');
  // Override the root table so names containing dots remain exact TOML keys.
  // An empty table alone would merge with, rather than erase, native settings.
  return { features: Object.fromEntries(codexDisabledFeatures.map(feature => [feature, false])), mcp_servers: Object.fromEntries(names.map(name => [name, { enabled: false }])) };
}
