import type { Provider, Runtime } from '@amp/office-contracts';

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
export interface ProviderMessage { role: 'user' | 'assistant'; content: string; }
export interface ProviderRunInput {
  provider: Provider;
  runtime: Runtime;
  model: string;
  apiKey: string;
  instructions: string;
  messages: ProviderMessage[];
  requestId: string;
  fetcher?: Fetcher;
}
export interface ProviderPollInput {
  provider: Provider;
  runtime: Runtime;
  apiKey: string;
  providerSessionId: string;
  fetcher?: Fetcher;
}
export interface ProviderRunResult {
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  providerSessionId: string | null;
  output: string;
  error: string | null;
  /** Provider-side permissions are never automatically approved by this adapter. */
  needsAction?: boolean;
}

export class ProviderError extends Error {
  constructor(readonly code: string, message: string, readonly status = 502) {
    super(message);
    this.name = 'ProviderError';
  }
}

const OPENAI = 'https://api.openai.com/v1';
const ANTHROPIC = 'https://api.anthropic.com/v1';
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const ANTHROPIC_VERSION = '2026-10-21';
const MANAGED_BETA = 'managed-agents-2026-04-01';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 16000;
export const MANAGED_CLAUDE_BUDGET_CENTS = 125;
export const isDesktopRuntime = (runtime: string): boolean => ['desktop-codex', 'desktop-claude', 'ollama'].includes(runtime);

type JsonRecord = Record<string, unknown>;
interface RequestContext { fetcher: Fetcher; signal: AbortSignal; }

function context(fetcher: Fetcher | undefined, timeout: number): RequestContext {
  return { fetcher: fetcher ?? fetch, signal: AbortSignal.timeout(timeout) };
}
function record(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
}
function records(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.map(record).filter(item => Object.keys(item).length > 0) : [];
}
function text(value: unknown): string { return typeof value === 'string' ? value : ''; }
function credential(apiKey: string): void {
  if (typeof apiKey !== 'string' || apiKey.length < 8 || apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey)) {
    throw new ProviderError('provider_key_invalid', 'Enter a valid provider API key.', 400);
  }
}
function modelId(model: string): string {
  const normalized = model.replace(/^models\//, '');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(normalized)) {
    throw new ProviderError('model_required', 'Choose a valid model for this worker.', 400);
  }
  return normalized;
}
function sessionId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(value)) {
    throw new ProviderError('provider_response_invalid', 'The provider returned an invalid session reference.');
  }
  return value;
}
function output(value: string, apiKey: string): string {
  const sanitized = value.split(apiKey).join('[REDACTED]');
  return sanitized.length > MAX_OUTPUT_CHARS
    ? `${sanitized.slice(0, MAX_OUTPUT_CHARS - 40)}\n[Display output truncated.]`
    : sanitized;
}
function apiError(status: number): ProviderError {
  if (status === 401) return new ProviderError('provider_authentication_failed', 'The provider rejected this API key. Reconnect the provider.', 401);
  if (status === 403) return new ProviderError('provider_access_denied', 'This provider account does not have access to the selected model or runtime.', 403);
  if (status === 429) return new ProviderError('provider_rate_limited', 'The provider rate or usage limit was reached. Try again later.', 429);
  if (status === 400 || status === 404 || status === 422) return new ProviderError('provider_request_rejected', 'The provider could not accept this model or runtime configuration. Check model availability and account access.', 400);
  return new ProviderError('provider_unavailable', 'The provider is unavailable. Try again later.');
}
async function boundedJson(response: Response): Promise<JsonRecord> {
  if (!response.body) throw new ProviderError('provider_response_invalid', 'The provider returned an empty response.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, body = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new ProviderError('provider_response_too_large', 'The provider response exceeded the supported size.');
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    const parsed: unknown = JSON.parse(body);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON object');
    return parsed as JsonRecord;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('provider_response_invalid', 'The provider returned an unreadable response.');
  } finally { reader.releaseLock(); }
}
async function request(ctx: RequestContext, url: string, headers: Record<string, string>, body?: unknown): Promise<JsonRecord> {
  try {
    const response = await ctx.fetcher(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: ctx.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw apiError(response.status);
    }
    return await boundedJson(response);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (ctx.signal.aborted || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name))) {
      throw new ProviderError('provider_timeout', 'The provider request timed out. Its managed session may still be running.', 504);
    }
    throw new ProviderError('provider_unavailable', 'The provider could not be reached. Try again later.');
  }
}
function openAIHeaders(apiKey: string, managed = false): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}`, ...(managed ? { 'OpenAI-Beta': 'agents=v1' } : {}) };
}
function anthropicHeaders(apiKey: string, managed = false): Record<string, string> {
  return { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION, ...(managed ? { 'anthropic-beta': MANAGED_BETA } : {}) };
}
function normalizedMessages(messages: ProviderMessage[]): ProviderMessage[] {
  if (!Array.isArray(messages) || messages.length === 0) throw new ProviderError('provider_input_invalid', 'Enter a message or task for this worker.', 400);
  const selected = messages.slice(-24);
  const latest = selected[selected.length - 1]!;
  if (typeof latest.content !== 'string' || latest.content.length > 64000) throw new ProviderError('provider_input_invalid', 'The worker request is too long. Split it into smaller tasks.', 400);
  let remaining = 96000;
  const result: ProviderMessage[] = [];
  for (let i = selected.length - 1; i >= 0; i--) {
    const message = selected[i]!;
    if (!['user', 'assistant'].includes(message.role) || typeof message.content !== 'string') throw new ProviderError('provider_input_invalid', 'The worker context is invalid.', 400);
    const content = i === selected.length - 1 ? message.content : message.content.slice(0, Math.min(remaining, 12000));
    if (content) result.unshift({ role: message.role, content });
    remaining -= content.length;
    if (remaining <= 0) break;
  }
  if (result.length === 0 || result[result.length - 1]!.role !== 'user') throw new ProviderError('provider_input_invalid', 'A worker run must end with a user request.', 400);
  return result;
}
function validateRuntime(provider: Provider, runtime: Runtime): void {
  if (provider === 'ollama' || isDesktopRuntime(runtime)) throw new ProviderError('desktop_runtime_required', 'This runtime requires the local desktop app.', 400);
  if (!['openai', 'anthropic', 'gemini'].includes(provider)) throw new ProviderError('provider_not_supported', 'Choose a supported provider.', 400);
  if (!['chat', 'codex', 'claude-managed'].includes(runtime) || (runtime === 'codex' && provider !== 'openai') || (runtime === 'claude-managed' && provider !== 'anthropic')) {
    throw new ProviderError('runtime_not_supported', 'This runtime is not supported by the selected provider.', 400);
  }
}
function finalResult(status: ProviderRunResult['status'], providerSessionId: string | null, result: string, apiKey: string, error: string | null = null): ProviderRunResult {
  if (providerSessionId?.includes(apiKey)) throw new ProviderError('provider_response_invalid', 'The provider returned an invalid session reference.');
  return { status, providerSessionId, output: output(result, apiKey), error };
}
function contentText(content: unknown, acceptedTypes: readonly string[]): string {
  return records(content).filter(part => acceptedTypes.includes(text(part.type))).map(part => text(part.text)).join('\n');
}

/** Verification lists available models. It does not claim managed-runtime entitlement. */
export async function verifyConnection(provider: Provider, apiKey: string, fetcher?: Fetcher): Promise<{ models: string[] }> {
  credential(apiKey);
  validateRuntime(provider, 'chat');
  const ctx = context(fetcher, 15000);
  let data: JsonRecord;
  let ids: string[];
  if (provider === 'openai') {
    data = await request(ctx, `${OPENAI}/models`, openAIHeaders(apiKey));
    if (!Array.isArray(data.data)) throw new ProviderError('provider_response_invalid', 'The provider returned an invalid model catalogue.');
    ids = records(data.data).map(item => text(item.id));
  } else if (provider === 'anthropic') {
    data = await request(ctx, `${ANTHROPIC}/models?limit=100`, anthropicHeaders(apiKey));
    if (!Array.isArray(data.data)) throw new ProviderError('provider_response_invalid', 'The provider returned an invalid model catalogue.');
    ids = records(data.data).map(item => text(item.id));
  } else {
    data = await request(ctx, `${GEMINI}/models?pageSize=1000`, { 'x-goog-api-key': apiKey });
    if (!Array.isArray(data.models)) throw new ProviderError('provider_response_invalid', 'The provider returned an invalid model catalogue.');
    ids = records(data.models).filter(item => Array.isArray(item.supportedGenerationMethods) && item.supportedGenerationMethods.includes('generateContent')).map(item => text(item.name).replace(/^models\//, ''));
  }
  const models = [...new Set(ids.filter(id => !id.includes(apiKey) && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(id)))].sort().slice(0, 500);
  return { models };
}

export async function startProviderRun(input: ProviderRunInput): Promise<ProviderRunResult> {
  credential(input.apiKey);
  validateRuntime(input.provider, input.runtime);
  const model = modelId(input.model);
  if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(input.requestId) || typeof input.instructions !== 'string') throw new ProviderError('provider_input_invalid', 'The worker run identity or instructions are invalid.', 400);
  const messages = normalizedMessages(input.messages);
  if (input.instructions.length > 128000) throw new ProviderError('provider_context_too_large', 'The worker context is too large. Shorten its instructions or shared project context.', 400);
  const instructions = input.instructions;
  const ctx = context(input.fetcher, input.runtime === 'chat' ? 45000 : 15000);
  if (input.runtime === 'codex') {
    // https://developers.openai.com/api/docs/guides/agents-api/sessions
    const data = await request(ctx, `${OPENAI}/agents/sessions`, { ...openAIHeaders(input.apiKey, true), 'Idempotency-Key': input.requestId }, {
      agent: { model, instructions },
      environment: { type: 'openai_hosted', network: { access: 'disabled' } },
      input: messages.map(message => `${message.role.toUpperCase()}:\n${message.content}`).join('\n\n'),
      stream: false,
    });
    return finalResult('running', sessionId(data.id), '', input.apiKey);
  }
  if (input.runtime === 'claude-managed') {
    // Resources are isolated per run; no authoring-environment credentials are passed.
    const headers = anthropicHeaders(input.apiKey, true);
    const agent = await request(ctx, `${ANTHROPIC}/agents`, headers, {
      name: `Agent Office ${input.requestId.slice(0, 60)}`,
      model,
      system: instructions,
      tools: [{ type: 'agent_toolset_20260401', configs: [{ name: 'web_search', enabled: false }, { name: 'web_fetch', enabled: false }] }],
    });
    const environment = await request(ctx, `${ANTHROPIC}/environments`, headers, {
      name: `Agent Office ${input.requestId.slice(0, 60)}`,
      config: { type: 'cloud', networking: { type: 'limited', allow_package_managers: false, allowed_hosts: [] } },
    });
    const data = await request(ctx, `${ANTHROPIC}/sessions`, headers, {
      agent: sessionId(agent.id), environment_id: sessionId(environment.id),
      title: 'Agent Office task',
      budget: { type: 'limit', max_list_cost: { amount: String(MANAGED_CLAUDE_BUDGET_CENTS), currency: 'USD' } },
      initial_events: [{ type: 'user.message', content: [{ type: 'text', text: messages.map(message => `${message.role.toUpperCase()}:\n${message.content}`).join('\n\n') }] }],
    });
    return finalResult('running', sessionId(data.id), '', input.apiKey);
  }
  if (input.provider === 'openai') {
    const data = await request(ctx, `${OPENAI}/responses`, openAIHeaders(input.apiKey), { model, instructions, input: messages, max_output_tokens: 4096, store: false });
    const result = text(data.output_text) || records(data.output).filter(item => item.type === 'message' && item.role === 'assistant').map(item => contentText(item.content, ['output_text'])).join('\n\n');
    if (typeof data.status !== 'string') throw new ProviderError('provider_response_invalid', 'The provider response did not include a terminal state.');
    if (data.status !== 'completed') return finalResult('failed', null, result, input.apiKey, 'The provider did not complete the response. Check output and retry with a smaller task.');
    if (!result) throw new ProviderError('provider_response_invalid', 'The provider did not return a text response.');
    return finalResult('completed', null, result, input.apiKey);
  }
  if (input.provider === 'anthropic') {
    const data = await request(ctx, `${ANTHROPIC}/messages`, anthropicHeaders(input.apiKey), { model, system: instructions, messages, max_tokens: 4096 });
    const result = contentText(data.content, ['text']);
    if (!result) throw new ProviderError('provider_response_invalid', 'The provider did not return a text response.');
    if (typeof data.stop_reason !== 'string') throw new ProviderError('provider_response_invalid', 'The provider response did not include a terminal state.');
    if (!['end_turn', 'stop_sequence'].includes(data.stop_reason)) return finalResult('failed', null, result, input.apiKey, 'The provider stopped before completing the response. Check output and use a smaller task.');
    return finalResult('completed', null, result, input.apiKey);
  }
  const data = await request(ctx, `${GEMINI}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': input.apiKey }, {
    systemInstruction: { parts: [{ text: instructions }] },
    contents: messages.map(message => ({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: message.content }] })),
    generationConfig: { maxOutputTokens: 4096 },
  });
  const candidate = records(data.candidates)[0] ?? {};
  const result = records(record(candidate.content).parts).map(part => text(part.text)).join('\n');
  if (!result) throw new ProviderError('provider_response_invalid', 'The provider did not return a usable text response.');
  if (typeof candidate.finishReason !== 'string') throw new ProviderError('provider_response_invalid', 'The provider response did not include a terminal state.');
  if (candidate.finishReason !== 'STOP') return finalResult('failed', null, result, input.apiKey, 'The provider stopped before completing the response. Check output and use a smaller task.');
  return finalResult('completed', null, result, input.apiKey);
}

/** Pull persisted provider state; a disconnected browser does not end managed work. */
export async function pollProviderRun(input: ProviderPollInput): Promise<ProviderRunResult> {
  credential(input.apiKey);
  validateRuntime(input.provider, input.runtime);
  if (input.runtime === 'chat') throw new ProviderError('runtime_not_pollable', 'Chat responses do not have a managed session to refresh.', 400);
  const id = sessionId(input.providerSessionId), ctx = context(input.fetcher, 15000);
  if (input.runtime === 'codex') {
    const headers = openAIHeaders(input.apiKey, true);
    const [session, turns, items] = await Promise.all([
      request(ctx, `${OPENAI}/agents/sessions/${id}`, headers),
      // Each app run creates a fresh session, so its root turn precedes subagents.
      request(ctx, `${OPENAI}/agents/sessions/${id}/turns?order=asc&limit=100`, headers),
      request(ctx, `${OPENAI}/agents/sessions/${id}/items?order=desc&limit=100`, headers),
    ]);
    const rootTurn = records(turns.data).find(turn => turn.subagent_id === null || turn.subagent_id === undefined);
    const messages = records(items.data).reverse().filter(item => item.type === 'message' && item.role === 'assistant' && (!rootTurn || item.turn_id === rootTurn.id));
    const finalMessages = messages.filter(message => message.phase === 'final_answer');
    const result = (finalMessages.length ? finalMessages : messages).map(message => contentText(message.content, ['output_text'])).join('\n\n');
    if (rootTurn?.status === 'completed') return finalResult('completed', id, result || 'The managed turn completed without a text response.', input.apiKey);
    if (rootTurn?.status === 'cancelled') return finalResult('cancelled', id, result, input.apiKey, 'The managed turn was cancelled.');
    if (rootTurn?.status === 'failed' || session.status === 'failed') return finalResult('failed', id, result, input.apiKey, 'The managed coding session failed. Review provider access, limits, and task configuration.');
    if (session.status === 'requires_action' || rootTurn?.status === 'waiting') return { ...finalResult('running', id, result, input.apiKey, 'This managed session needs additional provider-side input or approval before it can continue.'), needsAction: true };
    // An idle session is not a successful turn; wait for persisted terminal evidence.
    return finalResult('running', id, result, input.apiKey);
  }
  const headers = anthropicHeaders(input.apiKey, true);
  const query = new URLSearchParams({ beta: 'true', order: 'desc', limit: '100' });
  for (const type of ['agent.message', 'session.status_idle', 'session.error']) query.append('types[]', type);
  const [session, events] = await Promise.all([
    request(ctx, `${ANTHROPIC}/sessions/${id}`, headers),
    request(ctx, `${ANTHROPIC}/sessions/${id}/events?${query.toString()}`, headers),
  ]);
  const history = records(events.data);
  const result = [...history].reverse().filter(event => event.type === 'agent.message').map(event => contentText(event.content, ['text'])).join('\n\n');
  const idle = history.find(event => event.type === 'session.status_idle');
  const stopReason = record(idle?.stop_reason).type;
  if (session.status === 'terminated') return finalResult('failed', id, result, input.apiKey, 'The managed coding session was terminated.');
  if (session.status === 'idle' && idle && stopReason === 'end_turn') return finalResult('completed', id, result || 'The managed turn completed without a text response.', input.apiKey);
  if (session.status === 'idle' && ['requires_action', 'budget_reached'].includes(text(stopReason))) {
    const reason = stopReason === 'budget_reached' ? 'The managed session reached its $1.25 USD run budget.' : 'The managed session needs additional provider-side input or approval.';
    return { ...finalResult('running', id, result, input.apiKey, reason), needsAction: true };
  }
  if (session.status === 'idle' && ['retries_exhausted', 'refusal'].includes(text(stopReason))) return finalResult('failed', id, result, input.apiKey, 'The managed coding session could not complete the task.');
  return finalResult('running', id, result, input.apiKey);
}
