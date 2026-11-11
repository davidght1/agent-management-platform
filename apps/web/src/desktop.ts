import type { Connection, DesktopProvider, Run, Runtime } from '@amp/office-contracts';

export const desktopProviderLabels: Record<DesktopProvider, string> = {
  codex: 'Codex', 'claude-code': 'Claude Code', ollama: 'Ollama',
};

export function connectionRuntimes(connection: Connection): Runtime[] {
  if (connection.desktopProvider === 'codex') return ['desktop-codex'];
  if (connection.desktopProvider === 'claude-code') return ['desktop-claude'];
  if (connection.desktopProvider === 'ollama' || connection.provider === 'ollama') return ['ollama'];
  return connection.provider === 'openai' ? ['chat', 'codex'] : connection.provider === 'anthropic' ? ['chat', 'claude-managed'] : ['chat'];
}

export function connectionDescription(connection: Connection): string {
  if (connection.desktopProvider) return `${desktopProviderLabels[connection.desktopProvider]} · ${connection.authMode === 'local' ? 'Local model' : 'Native sign-in'}`;
  return 'Provider API';
}

export function isDesktopRuntime(runtime: Runtime): boolean {
  return runtime === 'desktop-codex' || runtime === 'desktop-claude' || runtime === 'ollama';
}

export function desktopRuntimeDescription(runtime: Runtime): string | null {
  if (runtime === 'desktop-codex') return 'Runs on this computer through the official Codex runtime and your native sign-in. Your plan limits apply. Review local tool permissions when requested.';
  if (runtime === 'desktop-claude') return 'Runs on this computer through official Claude Code and your native sign-in. Your plan limits apply. Review local tool permissions when requested.';
  if (runtime === 'ollama') return 'Uses an installed model through local Ollama. No paid inference API key is used. Model availability depends on this computer and its resources.';
  return null;
}

export function executionLabel(run: Run): string | null {
  if (run.executionSource === 'desktop-codex' || run.runtime === 'desktop-codex') return 'Codex · this computer';
  if (run.executionSource === 'desktop-claude' || run.runtime === 'desktop-claude') return 'Claude Code · this computer';
  if (run.executionSource === 'ollama' || run.runtime === 'ollama') return 'Ollama · this computer';
  return null;
}
