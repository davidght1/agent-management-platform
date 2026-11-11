export class RequestError extends Error {
  constructor(public readonly status: number, message: string) { super(message); this.name = 'RequestError'; }
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(path, { ...options, cache: 'no-store', credentials: 'same-origin', headers });
  const body = await response.json().catch(() => null) as { error?: { message?: string }; } | null;
  if (!response.ok) throw new RequestError(response.status, body?.error?.message ?? 'The request could not be completed. Please try again.');
  if (body === null && response.status !== 204) throw new RequestError(502, 'The workspace returned an unexpected response. Refresh the page and try again.');
  return body as T;
}
export function json(method: string, body?: unknown): RequestInit {
  return { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
}
export type Mutate = (work: () => Promise<void>, message?: string) => Promise<boolean>;
export function initials(name: string): string { return name.trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase() || 'A'; }
export function relativeTime(value: string): string {
  const difference = Math.max(0, Date.now() - Date.parse(value));
  if (difference < 60_000) return 'Just now';
  if (difference < 3_600_000) return `${Math.floor(difference / 60_000)}m ago`;
  if (difference < 86_400_000) return `${Math.floor(difference / 3_600_000)}h ago`;
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export const providerLabels = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini', ollama: 'Ollama' } as const;
export const runtimeLabels = { chat: 'Conversation · provider API', codex: 'Codex · managed coding API', 'claude-managed': 'Claude · managed coding API', 'desktop-codex': 'Codex · this computer', 'desktop-claude': 'Claude Code · this computer', ollama: 'Ollama · local model' } as const;
export const workerStatusLabels = { idle: 'Ready', working: 'Working', waiting_approval: 'Needs approval', paused: 'Paused', error: 'Needs attention' } as const;
