import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectResult, ResultFeedback } from '@amp/office-contracts';
import { resultRevisionPrompt } from './result-revision';
import { ResultRevisionDialog } from './ResultRevisionDialog';

const result: ProjectResult = { id: 'result-a', projectId: 'office-a', title: 'Inventory', kind: 'code', status: 'changes_requested', summary: '', content: '<!doctype html><html>Current exact source</html>', url: null, workerId: null, taskId: null, runId: null, fileId: null, createdAt: '2026-11-12T00:00:00Z', updatedAt: '2026-11-12T00:01:00Z' };
const comment: ResultFeedback = { id: 'feedback-a', projectId: 'office-a', resultId: 'result-a', content: 'Reject negative stock', createdAt: '2026-11-12T00:02:00Z' };
describe('explicit artifact revision requests', () => {
  it('shares only selected-result feedback and its frozen source/version', () => {
    const prompt = resultRevisionPrompt(result, [comment, { ...comment, id: 'foreign', projectId: 'office-b', content: 'OTHER OFFICE PRIVATE' }, { ...comment, id: 'another', resultId: 'result-b', content: 'OTHER RESULT PRIVATE' }], 'Fix validation');
    for (const value of ['Fix validation', 'Reject negative stock', result.content, result.id, result.updatedAt]) expect(prompt).toContain(value);
    expect(prompt).not.toContain('OTHER OFFICE PRIVATE'); expect(prompt).not.toContain('OTHER RESULT PRIVATE');
    expect(prompt).toContain('Do not claim the saved result has already changed');
  });
  it('bounds multilingual reference excerpts without inventing a complete source review', () => {
    const prompt = resultRevisionPrompt({ ...result, content: 'ש😀'.repeat(20_000) }, [{ ...comment, content: 'מ'.repeat(8_000) }], 'Keep all working behavior');
    expect(new TextEncoder().encode(prompt).length).toBeLessThan(24_000);
    expect(prompt).not.toContain('\uFFFD');
    expect(prompt).toContain('Reference excerpt truncated');
    expect(prompt).toContain('do not assume the omitted source was reviewed');
  });
  it('requires an explicit available agent and owner request before any send', () => {
    const html = renderToStaticMarkup(createElement(ResultRevisionDialog, { result, feedback: [comment], workers: [], busy: false, onClose: () => {}, onSubmit: async () => { throw new Error('Rendering must never start a run'); } }));
    expect(html).toContain('Send revision request'); expect(html).toContain('Choose an agent');
    expect(html).toContain('disabled=""'); expect(html).toContain('current result stays unchanged');
  });
});
