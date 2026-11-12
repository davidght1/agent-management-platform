import { describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret, isSecretStorageReady, SecretStorageError } from '../secrets.js';
import { pollProviderRun, ProviderError, startProviderRun, verifyConnection, type Fetcher, type ProviderRunInput } from './index.js';

const API_KEY = 'sk-test-office-only-1234567890';
const STORAGE_KEY = btoa('test-key-material'.padEnd(32, '!'));
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const base: ProviderRunInput = { provider: 'openai', runtime: 'chat', model: 'model-test', apiKey: API_KEY, instructions: 'Stay in this project.', messages: [{ role: 'user', content: 'Inspect this project.' }], requestId: 'request-1' };
function routes(handler: (url: string, init: RequestInit | undefined) => unknown): Fetcher {
  return vi.fn(async (url, init) => json(handler(url, init)));
}

describe('credential storage boundary', () => {
  it('uses a fresh nonce and binds ciphertext to both owner and connection', async () => {
    const first = await encryptSecret(API_KEY, STORAGE_KEY, 'owner-a', 'connection-a');
    const second = await encryptSecret(API_KEY, STORAGE_KEY, 'owner-a', 'connection-a');
    expect(first).not.toBe(second);
    expect(first).not.toContain(API_KEY);
    expect(await decryptSecret(first, STORAGE_KEY, 'owner-a', 'connection-a')).toBe(API_KEY);
    await expect(decryptSecret(first, STORAGE_KEY, 'owner-b', 'connection-a')).rejects.toBeInstanceOf(SecretStorageError);
    await expect(decryptSecret(first, STORAGE_KEY, 'owner-a', 'connection-b')).rejects.toBeInstanceOf(SecretStorageError);
  });

  it('fails closed for missing keys, modified ciphertext and malformed envelopes', async () => {
    expect(isSecretStorageReady(undefined)).toBe(false);
    expect(isSecretStorageReady(btoa('short'))).toBe(false);
    expect(isSecretStorageReady(STORAGE_KEY)).toBe(true);
    await expect(encryptSecret(API_KEY, undefined, 'owner', 'connection')).rejects.toMatchObject({ status: 503 });
    const ciphertext = await encryptSecret(API_KEY, STORAGE_KEY, 'owner', 'connection');
    const parts = ciphertext.split('.');
    parts[2] = `${parts[2]![0] === 'A' ? 'B' : 'A'}${parts[2]!.slice(1)}`;
    await expect(decryptSecret(parts.join('.'), STORAGE_KEY, 'owner', 'connection')).rejects.toMatchObject({ code: 'secret_storage_unavailable' });
    await expect(decryptSecret('plaintext-key', STORAGE_KEY, 'owner', 'connection')).rejects.toBeInstanceOf(SecretStorageError);
  });
});

describe('provider request boundaries', () => {
  it('discovers actual supported Gemini models without putting the key in the URL', async () => {
    const fetcher = routes((url, init) => {
      expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
      expect(url).not.toContain(API_KEY);
      expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(API_KEY);
      expect(init?.redirect).toBe('error');
      return { models: [{ name: 'models/gemini-example', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embedding-example', supportedGenerationMethods: ['embedContent'] }] };
    });
    expect(await verifyConnection('gemini', API_KEY, fetcher)).toEqual({ models: ['gemini-example'] });
  });

  it('does not return upstream error bodies or network exception contents', async () => {
    const upstream: Fetcher = vi.fn(async () => json({ error: { message: `Invalid key: ${API_KEY}` } }, 401));
    const error: unknown = await verifyConnection('openai', API_KEY, upstream).catch(error => error);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code: 'provider_authentication_failed', status: 401 });
    expect(String(error)).not.toContain(API_KEY);
    const network: Fetcher = vi.fn(async () => { throw new Error(`socket failure ${API_KEY}`); });
    const networkError: unknown = await verifyConnection('openai', API_KEY, network).catch(error => error);
    expect(String(networkError)).not.toContain(API_KEY);
    expect(networkError).toMatchObject({ code: 'provider_unavailable' });
  });

  it('does not label malformed discovery responses as connected or expose echoed keys in metadata', async () => {
    await expect(verifyConnection('openai', API_KEY, routes(() => ({})))).rejects.toMatchObject({ code: 'provider_response_invalid' });
    expect(await verifyConnection('openai', API_KEY, routes(() => ({ data: [{ id: API_KEY }, { id: 'valid-model' }] })))).toEqual({ models: ['valid-model'] });
    await expect(startProviderRun({ ...base, runtime: 'codex', fetcher: routes(() => ({ id: API_KEY })) })).rejects.toMatchObject({ code: 'provider_response_invalid' });
  });

  it('rejects unsupported runtime/vendor combinations and path-like model IDs before network access', async () => {
    const fetcher: Fetcher = vi.fn(async () => json({}));
    await expect(startProviderRun({ ...base, provider: 'gemini', runtime: 'codex', fetcher })).rejects.toMatchObject({ code: 'runtime_not_supported' });
    await expect(startProviderRun({ ...base, model: '../private', fetcher })).rejects.toMatchObject({ code: 'model_required' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps model output separate from hidden reasoning and redacts an exact credential echo', async () => {
    const fetcher = routes((url, init) => {
      expect(url).toBe('https://api.openai.com/v1/responses');
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'model-test', store: false, max_output_tokens: 4096 });
      return { status: 'completed', output: [{ type: 'reasoning', summary: [{ text: 'not a user response' }] }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Done ${API_KEY}` }] }] };
    });
    const run = await startProviderRun({ ...base, fetcher });
    expect(run).toMatchObject({ status: 'completed', providerSessionId: null, output: 'Done [REDACTED]' });
    expect(run.output).not.toContain('not a user response');
  });

  it('preserves complete code beyond the old display limit and warns on actual saved-output truncation', async () => {
    const html = '<!doctype html><html><body>' + 'x'.repeat(20_000) + '</body></html>';
    expect(await startProviderRun({ ...base, fetcher: routes(() => ({ status: 'completed', output_text: html })) })).toMatchObject({ status: 'completed', output: html, error: null });
    const oversized = '<!doctype html>' + 'ש🙂'.repeat(30_000) + API_KEY;
    const result = await startProviderRun({ ...base, fetcher: routes(() => ({ status: 'completed', output_text: oversized })) });
    expect(result.status).toBe('completed');
    expect(result.output.startsWith('<!doctype html>')).toBe(true);
    expect(new TextEncoder().encode(result.output).length).toBeLessThanOrEqual(80_000);
    expect(result.output).toContain('[Output incomplete:'); expect(result.output).not.toContain(API_KEY);
    expect(result.error).toMatch(/^Output incomplete:/);
  });

  it('preserves a stopped Claude response as failed instead of claiming the task completed', async () => {
    const fetcher = routes(() => ({ content: [{ type: 'text', text: 'Partial result' }], stop_reason: 'max_tokens' }));
    const run = await startProviderRun({ ...base, provider: 'anthropic', fetcher });
    expect(run.status).toBe('failed');
    expect(run.output).toBe('Partial result');
    expect(run.error).toContain('stopped');
  });
  it('keeps an authoritative empty managed completion empty and warns instead of inventing an artifact response', async () => {
    const fetcher = routes(url => url.includes('/turns?') ? { data: [{ id: 'turn-empty', status: 'completed' }] } : url.includes('/items?') ? { data: [] } : { status: 'idle' });
    expect(await pollProviderRun({ provider: 'openai', runtime: 'codex', apiKey: API_KEY, providerSessionId: 'session-empty', fetcher })).toMatchObject({ status: 'completed', output: '', error: expect.stringMatching(/^Output incomplete:/) });
  });

  it('requires authoritative terminal evidence for all nonstreaming chat providers', async () => {
    await expect(startProviderRun({ ...base, fetcher: routes(() => ({ output_text: 'Unfinished' })) })).rejects.toMatchObject({ code: 'provider_response_invalid' });
    await expect(startProviderRun({ ...base, provider: 'anthropic', fetcher: routes(() => ({ content: [{ type: 'text', text: 'Unfinished' }], stop_reason: null })) })).rejects.toMatchObject({ code: 'provider_response_invalid' });
    await expect(startProviderRun({ ...base, provider: 'gemini', fetcher: routes(() => ({ candidates: [{ content: { parts: [{ text: 'Unfinished' }] } }] })) })).rejects.toMatchObject({ code: 'provider_response_invalid' });
    expect(await startProviderRun({ ...base, provider: 'gemini', fetcher: routes(() => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Actual answer' }] } }] })) })).toMatchObject({ status: 'completed', output: 'Actual answer' });
  });

  it('preserves the current request and instruction constraints while bounding old history', async () => {
    const prompt = `${'a'.repeat(20000)}\nDo not deploy.`;
    const instructions = `${'project context '.repeat(3000)}\nOnly work in this office.`;
    const fetcher = routes((_url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body.instructions).toBe(instructions);
      expect(body.input.at(-1).content).toBe(prompt);
      expect(body.input[0].content.length).toBeLessThanOrEqual(12000);
      return { status: 'completed', output_text: 'Done' };
    });
    expect((await startProviderRun({ ...base, instructions, messages: [{ role: 'assistant', content: 'old'.repeat(10000) }, { role: 'user', content: prompt }], fetcher })).status).toBe('completed');
  });

  it('bounds bodies even when the response declares a small content-length', async () => {
    const fetcher: Fetcher = vi.fn(async () => new Response(JSON.stringify({ data: 'x'.repeat(2 * 1024 * 1024) }), { headers: { 'Content-Length': '1' } }));
    await expect(verifyConnection('openai', API_KEY, fetcher)).rejects.toMatchObject({ code: 'provider_response_too_large' });
  });

  it('normalizes timeouts without leaking exception contents', async () => {
    const fetcher: Fetcher = vi.fn(async () => { throw new DOMException(API_KEY, 'TimeoutError'); });
    const error: unknown = await startProviderRun({ ...base, fetcher }).catch(error => error);
    expect(error).toMatchObject({ code: 'provider_timeout', status: 504 });
    expect(String(error)).not.toContain(API_KEY);
  });
});

describe('managed coding lifecycle', () => {
  it('starts real Codex managed sessions with durable IDs, no implicit external network and an idempotency key', async () => {
    const fetcher = routes((url, init) => {
      expect(url).toBe('https://api.openai.com/v1/agents/sessions');
      expect(new Headers(init?.headers).get('OpenAI-Beta')).toBe('agents=v1');
      expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('request-1');
      expect(JSON.parse(String(init?.body))).toMatchObject({ stream: false, environment: { type: 'openai_hosted', network: { access: 'disabled' } }, agent: { model: 'model-test' } });
      return { id: 'sess_real', status: 'idle' };
    });
    expect(await startProviderRun({ ...base, runtime: 'codex', fetcher })).toMatchObject({ status: 'running', providerSessionId: 'sess_real', output: '' });
  });

  it('does not treat session idle or a completed subagent as root completion', async () => {
    const fetcher = routes(url => {
      if (url.includes('/turns?')) return { data: [{ id: 'child', subagent_id: 'sub-1', status: 'completed' }, { id: 'root', subagent_id: null, status: 'in_progress' }] };
      if (url.includes('/items?')) return { data: [{ type: 'message', role: 'assistant', turn_id: 'root', phase: 'commentary', content: [{ type: 'output_text', text: 'Still working' }] }] };
      return { status: 'idle' };
    });
    const run = await pollProviderRun({ provider: 'openai', runtime: 'codex', apiKey: API_KEY, providerSessionId: 'sess_real', fetcher });
    expect(run.status).toBe('running');
    expect(run.output).toBe('Still working');
  });

  it('uses persisted terminal root turns and final answers when polling after disconnect', async () => {
    const fetcher = routes(url => {
      if (url.includes('/turns?')) return { data: [{ id: 'root', subagent_id: null, status: 'completed' }] };
      if (url.includes('/items?')) return { data: [{ type: 'message', role: 'assistant', turn_id: 'root', phase: 'final_answer', content: [{ type: 'output_text', text: 'Verified output' }] }, { type: 'message', role: 'assistant', turn_id: 'root', phase: 'commentary', content: [{ type: 'output_text', text: 'Working' }] }] };
      return { status: 'idle' };
    });
    const run = await pollProviderRun({ provider: 'openai', runtime: 'codex', apiKey: API_KEY, providerSessionId: 'sess_real', fetcher });
    expect(run).toMatchObject({ status: 'completed', output: 'Verified output', providerSessionId: 'sess_real' });
  });

  it('surfaces a provider permission pause without sending automatic approvals', async () => {
    const fetcher = routes((url, init) => {
      expect(init?.method).toBe('GET');
      if (url.includes('/turns?')) return { data: [{ id: 'root', subagent_id: null, status: 'waiting' }] };
      if (url.includes('/items?')) return { data: [] };
      return { status: 'requires_action', required_actions: [{ type: 'function_call', arguments: '{}' }] };
    });
    expect(await pollProviderRun({ provider: 'openai', runtime: 'codex', apiKey: API_KEY, providerSessionId: 'sess_real', fetcher })).toMatchObject({ status: 'running', needsAction: true, providerSessionId: 'sess_real' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('creates isolated Claude managed resources and starts work with an initial event and budget', async () => {
    const fetcher = routes((url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(new Headers(init?.headers).get('anthropic-beta')).toBe('managed-agents-2026-04-01');
      if (url.endsWith('/agents')) return { id: 'agent_new' };
      if (url.endsWith('/environments')) {
        expect(body).toMatchObject({ config: { type: 'cloud', networking: { type: 'limited', allow_package_managers: false, allowed_hosts: [] } } });
        return { id: 'env_new' };
      }
      expect(url).toBe('https://api.anthropic.com/v1/sessions');
      expect(body).toMatchObject({ agent: 'agent_new', environment_id: 'env_new', budget: { type: 'limit', max_list_cost: { amount: '125', currency: 'USD' } }, initial_events: [{ type: 'user.message' }] });
      return { id: 'sesn_new', status: 'running' };
    });
    expect(await startProviderRun({ ...base, provider: 'anthropic', runtime: 'claude-managed', fetcher })).toMatchObject({ status: 'running', providerSessionId: 'sesn_new' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('distinguishes Claude end-turn evidence from idle alone and budget/approval pauses', async () => {
    const poll = (stopReason?: string) => pollProviderRun({ provider: 'anthropic', runtime: 'claude-managed', apiKey: API_KEY, providerSessionId: 'sesn_real', fetcher: routes(url => url.includes('/events?') ? { data: [...(stopReason ? [{ type: 'session.status_idle', stop_reason: { type: stopReason } }] : []), { type: 'agent.message', content: [{ type: 'text', text: 'Actual response' }] }] } : { status: 'idle' }) });
    expect((await poll()).status).toBe('running');
    expect(await poll('end_turn')).toMatchObject({ status: 'completed', output: 'Actual response' });
    expect(await poll('requires_action')).toMatchObject({ status: 'running', needsAction: true });
    expect(await poll('budget_reached')).toMatchObject({ status: 'running', needsAction: true, error: expect.stringContaining('$1.25') });
  });
});
