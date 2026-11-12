import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Worker } from '@amp/office-contracts';
import { AgentEditor } from './components/AgentEditor';
import { OfficeScene } from './components/OfficeScene';
import { createOfficeLayout } from './components/scene-layout';
import { approximateWorkspace, getWorkspaceSlot, numberedWorkspaces } from './workspaces';

const worker: Worker = { id: 'worker-a', projectId: 'office-a', name: 'Builder', role: 'Frontend engineer', jobTitle: '', department: 'Engineering', reportingManagerId: null, workspace: 'A-49', instructions: '', connectionId: null, provider: null, runtime: 'chat', model: '', color: '#6031dc', avatar: 0, isManager: false, status: 'idle', currentTask: null, createdAt: '2026-11-10T08:00:00Z' };
const noop = () => {};
const editorProps = { projectId: worker.projectId, workers: [], connections: [], runs: [], mutate: async () => true, busy: false, onClose: noop, onConnect: noop };

describe('workspace choices and rendered placement', () => {
  it('offers only numbered desks that reserve the matching rendered workstation', () => {
    expect(numberedWorkspaces).toHaveLength(48);
    for (const [index, workspace] of numberedWorkspaces.entries()) {
      const layout = createOfficeLayout([{ ...worker, workspace }]);
      expect(getWorkspaceSlot(workspace)).toBe(index);
      expect(layout.desks[0]).toMatchObject({ ...layout.workstations[index], workspaceExact: true });
    }
    const html = renderToStaticMarkup(createElement(AgentEditor, editorProps));
    expect(html).toContain('value="A-48"');
    expect(html).not.toContain('value="A-49"');
  });

  it('preserves a saved out-of-range workspace and identifies its approximate position', () => {
    const layout = createOfficeLayout([worker]);
    expect(getWorkspaceSlot(worker.workspace)).toBeNull();
    expect(layout.desks[0]?.workspaceExact).toBe(false);
    expect(layout.desks[0]?.worker.workspace).toBe('A-49');
    const html = renderToStaticMarkup(createElement(AgentEditor, { ...editorProps, workers: [worker], worker }));
    expect(html).toContain('<option value="A-49" selected="">A-49 · Saved label · approximate position — current desk</option>');
    const scene = renderToStaticMarkup(createElement(OfficeScene, { workers: [worker], selectedWorkerId: null, onSelectWorker: noop, theme: 'sage' }));
    expect(scene).toContain('workspace A-49, approximate position');
    expect(scene).toContain('A-49 · approximate');
  });

  it('recognizes existing canonical casing and distinguishes cabin and custom labels', () => {
    expect(getWorkspaceSlot(' a-48 ')).toBe(47);
    expect(approximateWorkspace('CEO Desk')).toBe(false);
    expect(approximateWorkspace('')).toBe(false);
    expect(approximateWorkspace('Research corner')).toBe(true);
  });
});
