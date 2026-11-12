import { describe, expect, it, vi } from 'vitest';
import { activateCommandTarget, firstCommandTarget } from './command-search';

const empty = { projects: [], workers: [], tasks: [], pages: [] };

describe('command search activation', () => {
  it('opens the exact task when the matching result is a task', () => {
    const actions = { organization: vi.fn(), worker: vi.fn(), task: vi.fn(), page: vi.fn() };
    activateCommandTarget(firstCommandTarget({ ...empty, tasks: [{ id: 'matching-task' }, { id: 'another-task' }] }), actions);
    expect(actions.task).toHaveBeenCalledExactlyOnceWith('matching-task');
    expect(actions.worker).not.toHaveBeenCalled();
    expect(actions.page).not.toHaveBeenCalled();
  });

  it('activates a matching page when no organization, agent or task matches', () => {
    const actions = { organization: vi.fn(), worker: vi.fn(), task: vi.fn(), page: vi.fn() };
    activateCommandTarget(firstCommandTarget({ ...empty, pages: [{ id: 'reports' }] }), actions);
    expect(actions.page).toHaveBeenCalledExactlyOnceWith('reports');
  });

  it('uses the first visible result group and safely ignores no matches', () => {
    expect(firstCommandTarget({ projects: [{ id: 'office' }], workers: [{ id: 'worker' }], tasks: [{ id: 'task' }], pages: [{ id: 'reports' }] })).toEqual({ kind: 'organization', id: 'office' });
    expect(firstCommandTarget({ ...empty, workers: [{ id: 'worker' }], tasks: [{ id: 'task' }] })).toEqual({ kind: 'worker', id: 'worker' });
    const action = vi.fn();
    activateCommandTarget(firstCommandTarget(empty), { organization: action, worker: action, task: action, page: action });
    expect(action).not.toHaveBeenCalled();
  });
});
