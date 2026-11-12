import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Project } from '@amp/office-contracts';
import { ProjectDialog } from './ProjectDialog';

const project: Project = { id: 'project-fixture', name: 'Existing organization', description: '', goal: 'Keep existing goal', theme: 'ocean', categories: [], repositoryUrl: null, archived: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', workerCount: 1, departmentCount: 1, runningCount: 0, pendingApprovalCount: 0 };
const html = (theme: string) => renderToStaticMarkup(createElement(ProjectDialog, { project: { ...project, theme }, onClose: () => {}, onCreated: () => {}, mutate: async () => true, busy: false }));

describe('organization settings loaded draft', () => {
  it.each(['ocean', 'warm', 'rose', 'future-custom'])('preserves the current %s palette as an actual selectable value', theme => {
    expect(html(theme)).toContain(`value="${theme}" selected=""`);
  });
  it('does not offer a settings save before the loaded draft changes', () => {
    expect(html('ocean')).toMatch(/<button[^>]*disabled=""[^>]*type="submit"[^>]*>Save changes<\/button>/);
    expect(html('ocean')).toContain('Keep existing goal');
  });
});
