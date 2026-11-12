import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Connection, Worker } from '@amp/office-contracts';
import { AgentEditor } from './AgentEditor';
import { AgentModelPicker, agentConnectionGroups, connectionNeedsAttention, defaultAgentModel, nativeModelChoices } from './AgentModelPicker';
import { desktopRuntimeDescription } from '../desktop';

const checkedAt = '2026-11-12T09:15:00.000Z';
const codex: Connection = { id: 'native-codex', name: 'My ChatGPT account', provider: 'openai', desktopProvider: 'codex', authMode: 'subscription', status: 'connected', models: ['model-a', 'model-b'], modelCatalog: { status: 'fresh', checkedAt, message: 'Two models returned by Codex.' }, modelDescriptors: [{ id: 'model-a', displayName: 'Native A', description: 'A detailed native description.' }, { id: 'model-b', displayName: 'Native B', description: 'Fast model for shorter tasks.', isDefault: true }], createdAt: checkedAt };
const ollama: Connection = { id: 'local-ollama', name: 'Installed local models', provider: 'ollama', desktopProvider: 'ollama', authMode: 'local', status: 'connected', models: ['installed:1b', 'installed:3b'], modelCatalog: { status: 'fresh', checkedAt, message: 'Two installed models returned by Ollama.' }, createdAt: checkedAt };
const apiConnection: Connection = { id: 'api-key', name: 'Optional API', provider: 'openai', authMode: 'api-key', status: 'connected', models: ['api-listed'], createdAt: checkedAt };
const worker: Worker = { id: 'worker-a', projectId: 'office-a', name: 'Developer', role: 'Implementation engineer', jobTitle: '', department: 'Engineering', reportingManagerId: null, workspace: 'A-01', instructions: '', connectionId: codex.id, provider: 'openai', runtime: 'desktop-codex', model: 'model-a', color: '#7c5cdb', avatar: 0, isManager: false, status: 'idle', currentTask: null, createdAt: checkedAt };
const noop = () => {};
const renderPicker = (connection = codex, value = 'model-a') => renderToStaticMarkup(createElement(AgentModelPicker, { connection, value, onChange: noop, onRefresh: async () => {} }));
const renderEditor = (saved: Worker = worker, connections: Connection[] = [codex, ollama, apiConnection]) => renderToStaticMarkup(createElement(AgentEditor, { projectId: saved.projectId, worker: saved, workers: [saved], connections, runs: [], mutate: async () => true, busy: false, onClose: noop, onConnect: noop, onRefreshModels: async () => {}, initialTab: 'model' }));

describe('per-agent model sources', () => {
  it('groups subscription, actually local and separately billed API connections in the existing editor', () => {
    expect(agentConnectionGroups([apiConnection, ollama, codex]).map(group => [group.label, group.connections.map(item => item.id)])).toEqual([
      ['Subscription accounts', [codex.id]], ['Free on this computer', [ollama.id]], ['API connections', [apiConnection.id]],
    ]);
    const html = renderEditor();
    for (const label of ['Subscription accounts', 'Free on this computer', 'API connections']) expect(html).toContain(`<optgroup label="${label}">`);
    expect(html).toContain('Codex through your ChatGPT plan');
    expect(html).toContain('Optional · separate provider billing');
    expect(html).toContain('Provider connection');
    expect(agentConnectionGroups([])).toEqual([]);
  });

  it('does not unlock a legacy Claude subscription or a native Codex API-key override', () => {
    const claude: Connection = { ...codex, id: 'native-claude', name: 'Legacy Claude', provider: 'anthropic', desktopProvider: 'claude-code' };
    expect(connectionNeedsAttention(claude)).toBe(true);
    expect(connectionNeedsAttention({ ...codex, authMode: 'api-key' })).toBe(true);
    expect(connectionNeedsAttention(codex)).toBe(false);
    expect(connectionNeedsAttention(ollama)).toBe(false);
    const html = renderEditor(worker, [claude, codex]);
    expect(html).toMatch(/<option value="native-claude" disabled="">/);
    expect(html).toContain('provider approval required');
    expect(desktopRuntimeDescription('desktop-claude')).toContain('requires prior Anthropic approval');
  });

  it('retains the ordinary API custom-ID input instead of limiting it to native discovery', () => {
    const html = renderEditor({ ...worker, connectionId: apiConnection.id, runtime: 'chat', model: 'my-provider-custom-id' });
    expect(html).toContain('value="my-provider-custom-id"');
    expect(html).toContain('maxLength="200"');
    expect(html).toContain('Choose or enter a model ID');
    expect(html).toContain('<datalist');
    expect(html).toContain('api-listed');
    expect(html).not.toContain('aria-label="Search available models"');
    expect(html).toContain('API usage is billed separately by the provider.');
  });
});

describe('actual native model discovery choices', () => {
  it('searches all returned models by ID, native name and description without adding descriptor-only models', () => {
    const connection = { ...codex, models: [...codex.models, 'model-c', 'model-a'], modelDescriptors: [...codex.modelDescriptors!, { id: 'not-returned', displayName: 'UNAVAILABLE EXTRA' }] };
    expect(nativeModelChoices(connection).map(model => model.id)).toEqual(['model-a', 'model-b', 'model-c']);
    expect(nativeModelChoices(connection, 'model-c').map(model => model.id)).toEqual(['model-c']);
    expect(nativeModelChoices(connection, 'NATIVE A').map(model => model.id)).toEqual(['model-a']);
    expect(nativeModelChoices(connection, 'shorter tasks').map(model => model.id)).toEqual(['model-b']);
    expect(nativeModelChoices(connection, 'UNAVAILABLE EXTRA')).toEqual([]);
    const html = renderPicker(connection);
    expect(html).toContain('aria-label="Search available models"');
    for (const id of ['model-a', 'model-b', 'model-c']) expect(html).toContain(`value="${id}"`);
    expect(html).not.toContain('UNAVAILABLE EXTRA');
  });

  it('uses a provider-reported default only and never treats the first entry as smartest', () => {
    expect(defaultAgentModel(codex)).toBe('model-b');
    expect(defaultAgentModel({ ...codex, modelDescriptors: [] })).toBe('');
    expect(defaultAgentModel({ ...codex, modelDescriptors: [{ id: 'not-returned', isDefault: true }] })).toBe('');
    expect(defaultAgentModel({ ...codex, modelDescriptors: codex.models.map(id => ({ id, isDefault: true })) })).toBe('');
    expect(defaultAgentModel(apiConnection)).toBe('');
    const html = renderPicker(codex, 'model-b');
    expect(html).toContain('Provider default');
    expect(html).not.toMatch(/smartest|most powerful|best model|recommended model/i);
    expect(html).toMatch(/<option value="model-b" selected="">Native B/);
  });

  it('does not replace an agent’s saved model when the provider default or model list changes', () => {
    const original = renderPicker(codex, 'model-a');
    const changed = renderPicker({ ...codex, models: ['model-b'], modelDescriptors: [{ id: 'model-b', displayName: 'New native default', isDefault: true }] }, 'model-a');
    expect(original).toMatch(/<option value="model-a" selected="">/);
    expect(changed).toMatch(/<option value="model-a" disabled="" selected="">model-a — unavailable in the returned list<\/option>/);
    expect(changed).toContain('This saved selection is not in the returned model list. It is retained');
    expect(changed).not.toMatch(/<option value="model-b" selected=/);
  });

  it('preserves a saved model with an empty unavailable catalog and shows actual failure metadata', () => {
    const html = renderPicker({ ...codex, models: [], modelCatalog: { status: 'unavailable', message: 'Native model discovery is unavailable.' } }, 'saved-native-id');
    expect(html).toMatch(/value="saved-native-id" disabled="" selected=""/);
    expect(html).toContain('Model list unavailable');
    expect(html).toContain('Native model discovery is unavailable.');
    expect(html).toContain('No models were returned');
    expect(html).toContain('Last check not available');
  });

  it('shows stale and incomplete state and the exact runtime-reported check time', () => {
    const html = renderPicker({ ...codex, modelCatalog: { status: 'stale', checkedAt, incomplete: true, message: 'Last successful list is retained after a failed refresh.' } });
    expect(html).toContain('role="status" aria-label="Model availability"');
    expect(html).toContain('Last known model list · partial list');
    expect(html).toContain(`<time dateTime="${checkedAt}">`);
    expect(html).toContain('Last successful list is retained');
    expect(html).toContain('only part of its model list');
    expect(html).toContain('Refresh available models');
    expect(html).not.toContain('Model list checked');
  });

  it('renders provider names, descriptions and discovery messages as escaped text', () => {
    const html = renderPicker({ ...codex, modelDescriptors: [{ id: 'model-a', displayName: '<script>name()</script>', description: '<img src=x onerror=bad()>' }], modelCatalog: { status: 'fresh', checkedAt, message: '<script>status()</script>' } });
    expect(html).toContain('&lt;script&gt;name()&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=bad()&gt;');
    expect(html).toContain('&lt;script&gt;status()&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
  });

  it('keeps source costs and physical limits explicit without inventing an application quota', () => {
    const native = renderPicker(codex);
    const local = renderPicker(ollama, 'installed:1b');
    expect(native).toContain('Provider plan and rate limits apply');
    expect(native).toContain('no per-agent request quota');
    expect(local).toContain('without an account or inference API fee');
    expect(local).toContain('no request quota; memory and speed depend on your hardware');
    expect(native + local).not.toMatch(/unlimited|daily quota|requests remaining|credits remaining/i);
  });

  it('keeps saved choices separate for different agents and preserves a missing connection', () => {
    const first = renderEditor(worker);
    const second = renderEditor({ ...worker, id: 'worker-b', name: 'Tester', model: 'model-b' });
    expect(first).toMatch(/<option value="model-a" selected="">/);
    expect(second).toMatch(/<option value="model-b" selected="">/);
    const missing = renderEditor({ ...worker, connectionId: 'removed-connection', model: 'saved-model' }, []);
    expect(missing).toContain('value="removed-connection" disabled="" selected=""');
    expect(missing).toContain('Saved model selection');
    expect(missing).toContain('<code>saved-model</code>');
    expect(missing).not.toContain('value="model-b"');
  });
});
