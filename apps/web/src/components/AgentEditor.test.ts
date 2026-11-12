import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Connection, Worker } from '@amp/office-contracts';
import { AgentEditor, type AgentEditorProps } from './AgentEditor';

const worker: Worker = { id: 'worker-a', projectId: 'office-a', name: 'Fixture analyst', role: 'Custom analyst', jobTitle: 'Operations analyst', department: 'Operations', reportingManagerId: null, workspace: 'A-48', instructions: 'Keep the original instructions.', connectionId: 'connection-a', provider: 'openai', runtime: 'chat', model: 'fixture-model', color: '#7c5cdb', avatar: 0, isManager: false, status: 'idle', currentTask: null, createdAt: '2026-11-12T08:00:00Z', editRevision: 0 };
const connection: Connection = { id: 'connection-a', name: 'Fixture connection', provider: 'openai', status: 'connected', models: ['fixture-model'], createdAt: worker.createdAt };
const noop = () => {};
const base: AgentEditorProps = { projectId: worker.projectId, worker, workers: [worker], connections: [connection], runs: [], mutate: async () => true, busy: false, onClose: noop, onConnect: noop };
const render = (overrides: Partial<AgentEditorProps> = {}) => renderToStaticMarkup(createElement(AgentEditor, { ...base, ...overrides }));

describe('Agent editor captured edit revision', () => {
  it('accepts revision zero without requiring a refresh and retains the shared 48th desk', () => {
    const html = render();
    expect(html).not.toContain('Load latest agent');
    expect(html).toContain('<button type="submit" class="button button-primary">Save changes</button>');
    expect(html).toContain('A-48 · Open Workspace — current desk');
    expect(html).toContain('A-01–A-48 reserve an exact position.');
  });

  it('requires an explicit latest-version load before an older fixture can save or deactivate', () => {
    const legacy = { ...worker }; delete legacy.editRevision;
    const html = render({ worker: legacy, workers: [legacy] });
    expect(html).toContain('Your draft is still here and has not been saved.');
    expect(html).toContain('Loading it discards this draft.');
    expect(html).toContain('Load latest agent');
    expect(html).toContain('<button type="submit" class="button button-primary" disabled="">Save changes</button>');
    expect(html).toContain('<button type="button" class="button button-danger" disabled="">');
    expect(html).toContain('value="Fixture analyst"');
  });

  it.each([-1, Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects an invalid captured revision %s for writes', editRevision => {
    const invalid = { ...worker, editRevision };
    const html = render({ worker: invalid, workers: [invalid] });
    expect(html).toContain('Load latest agent');
    expect(html).toContain('<button type="submit" class="button button-primary" disabled="">Save changes</button>');
  });

  it('does not confuse ordinary working status with an edit conflict', () => {
    const working = { ...worker, status: 'working' as const, currentTask: 'Actual work' };
    const html = render({ worker: working, workers: [working] });
    expect(html).not.toContain('Load latest agent');
    expect(html).toContain('<button type="submit" class="button button-primary">Save changes</button>');
  });

  it('keeps adding a new agent independent from existing-worker revision checks', () => {
    const withoutWorker = { ...base }; delete withoutWorker.worker;
    const html = renderToStaticMarkup(createElement(AgentEditor, withoutWorker));
    expect(html).toContain('Add new agent');
    expect(html).toContain('Add agent</button>');
    expect(html).not.toContain('Load latest agent');
    expect(html).not.toContain('Deactivate</button>');
  });
});
