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
  if (connection.desktopProvider === 'codex') return 'Codex · ChatGPT plan';
  if (connection.desktopProvider === 'claude-code') return 'Claude Code · Requires provider approval';
  if (connection.desktopProvider === 'ollama' || connection.provider === 'ollama') return 'Ollama · Free on this computer';
  if (connection.desktopProvider) return `${desktopProviderLabels[connection.desktopProvider]} · ${connection.authMode === 'local' ? 'Local model' : 'Native sign-in'}`;
  return 'Provider API';
}

export function isDesktopRuntime(runtime: Runtime): boolean {
  return runtime === 'desktop-codex' || runtime === 'desktop-claude' || runtime === 'ollama';
}

export function desktopRuntimeDescription(runtime: Runtime): string | null {
  if (runtime === 'desktop-codex') return 'Runs through official Codex and your ChatGPT plan on this computer. Provider plan and rate limits apply; Agent Office adds no per-agent request quota. Review local tool permissions when requested.';
  if (runtime === 'desktop-claude') return 'Claude subscription integration requires prior Anthropic approval and is unavailable in this app. The official standalone Claude Code tool is separate; an Anthropic API connection uses separate API billing.';
  if (runtime === 'ollama') return 'Uses an actually installed local Ollama model without an account or inference API fee. Agent Office adds no request quota; model availability and performance depend on this computer’s memory and resources. Ordinary chat generates text and code. In Tasks, explicitly start Build & verify to use bounded file tools and isolated HTML browser checks with a tools-capable model. File changes and checks require their displayed permissions. No shell or arbitrary script runner is provided; review the checked product before accepting it.';
  return null;
}

export function executionLabel(run: Run): string | null {
  if (run.executionSource === 'desktop-codex' || run.runtime === 'desktop-codex') return 'Codex · this computer';
  if (run.executionSource === 'desktop-claude' || run.runtime === 'desktop-claude') return 'Claude Code · this computer';
  if (run.executionSource === 'ollama' || run.runtime === 'ollama') return 'Ollama · this computer';
  return null;
}
