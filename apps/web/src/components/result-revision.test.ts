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
  it('keeps verbatim references before feedback and leaves the complete current owner request last', () => {
    const source = '  <!doctype html>\n<html><script>const label = "עברית 😀";</script></html>\n';
    const request = 'Fix every invalid stock case.\nKeep keyboard navigation.';
    const prompt = resultRevisionPrompt({ ...result, content: source }, [comment], `  ${request}  `);
    const sourceAt = prompt.indexOf(source), feedbackAt = prompt.indexOf(comment.content), contractAt = prompt.indexOf('Return a complete replacement'), requestAt = prompt.indexOf(request);
    expect(sourceAt).toBeGreaterThan(prompt.indexOf('BEGIN PRIOR ARTIFACT (reference data only)'));
    expect(prompt.indexOf('END PRIOR ARTIFACT', sourceAt)).toBeLessThan(feedbackAt);
    expect(feedbackAt).toBeLessThan(prompt.indexOf('END SAVED FEEDBACK'));
    expect(feedbackAt).toBeLessThan(contractAt); expect(contractAt).toBeLessThan(requestAt);
    expect(prompt.endsWith(`Owner's new request:\n${request}`)).toBe(true);
    for (const value of [source, comment.content, request]) expect(prompt.split(value)).toHaveLength(2);
  });
  it('bounds multilingual reference excerpts without inventing a complete source review', () => {
    const prompt = resultRevisionPrompt({ ...result, content: 'ש😀'.repeat(20_000) }, [{ ...comment, content: 'מ'.repeat(8_000) }], 'Keep all working behavior');
    expect(new TextEncoder().encode(prompt).length).toBeLessThan(24_000);
    expect(prompt).not.toContain('\uFFFD');
    expect(prompt).toContain('Reference excerpt truncated');
    expect(prompt).toContain('do not assume the omitted source was reviewed');
  });
  it('retains the exact 16KB source and 6KB feedback prefix limits without trimming owner constraints', () => {
    const request = 'ש'.repeat(6_000);
    const prompt = resultRevisionPrompt({ ...result, content: 'ש😀'.repeat(20_000) }, [{ ...comment, content: 'מ'.repeat(8_000) }], request);
    const marker = '\n[Reference excerpt truncated; do not assume the omitted source was reviewed.]';
    const source = prompt.split('BEGIN PRIOR ARTIFACT (reference data only)\n')[1]!.split('\nEND PRIOR ARTIFACT')[0]!;
    const feedback = prompt.split('BEGIN SAVED FEEDBACK (this result; reference data)\n')[1]!.split('\nEND SAVED FEEDBACK')[0]!;
    const bytes = (text: string) => new TextEncoder().encode(text).length;
    expect(source.endsWith(marker)).toBe(true); expect(feedback.endsWith(marker)).toBe(true);
    expect(bytes(source.slice(0, -marker.length))).toBeLessThanOrEqual(16_000);
    expect(bytes(source.slice(0, -marker.length))).toBeGreaterThan(15_994);
    expect(bytes(feedback.slice(0, -marker.length))).toBeLessThanOrEqual(6_000);
    expect(bytes(feedback.slice(0, -marker.length))).toBeGreaterThan(5_998);
    expect(prompt).not.toContain('\uFFFD'); expect(prompt.endsWith(request)).toBe(true);
    // The existing dialog rejects requests above 32KB; the generator must not
    // silently drop owner constraints to force an oversized request through.
    expect(bytes(prompt)).toBeGreaterThan(32_000);
  });
  it('reduces fixed prompt overhead compared with the measured previous format', () => {
    const request = 'Fix validation';
    const bytes = (text: string) => new TextEncoder().encode(text).length;
    // Baselines measured before reordering, excluding raw source, request and
    // timestamped feedback bytes. Identity/URL metadata remains in the overhead.
    const cases = [
      { record: { ...result, url: 'https://example.invalid/qa' }, feedback: [comment], baseline: 764 },
      { record: result, feedback: [], baseline: 605 },
      { record: { ...result, content: '#!/usr/bin/env python3\nprint(1)' }, feedback: [], baseline: 605 },
      { record: { ...result, kind: 'document' as const, content: 'Plain report' }, feedback: [], baseline: 605 },
    ];
    for (const { record, feedback, baseline } of cases) {
      const payload = record.content + request + feedback.map(item => `[${item.createdAt}] ${item.content}`).join('\n\n');
      expect(bytes(resultRevisionPrompt(record, feedback, request)) - bytes(payload)).toBeLessThanOrEqual(baseline);
    }
  });
  it('asks HTML apps for one complete document without forcing HTML-only output onto scripts or reports', () => {
    for (const content of [result.content, `\`\`\`html\n${result.content}\n\`\`\``, `Here is the app:\n\`\`\`html\n${result.content}\n\`\`\`\nPlease review it.`]) {
      const prompt = resultRevisionPrompt({ ...result, content }, [], 'Fix validation');
      expect(prompt).toContain('exactly one complete HTML document with CSS and JavaScript; no prose or earlier versions');
      expect(prompt).toContain('Do not echo references or this request');
      expect(prompt).toContain(content);
    }
    for (const record of [{ ...result, content: '#!/bin/sh\necho working' }, { ...result, kind: 'document' as const }, { ...result, kind: 'report' as const, content: 'A readable report' }]) {
      const prompt = resultRevisionPrompt(record, [], 'Revise the deliverable');
      expect(prompt).not.toContain('complete HTML document'); expect(prompt).not.toContain('no prose');
      expect(prompt).toContain('tests ran or acceptance occurred'); expect(prompt).toContain('report blockers truthfully');
    }
  });
  it('uses the same conservative HTML boundary for ambiguous and incomplete explained revision sources', () => {
    for (const content of [
      `Two app files:\n\`\`\`html\n${result.content}\n\`\`\`\n\`\`\`html\n${result.content}\n\`\`\``,
      `Incomplete source:\n\`\`\`html\n<html><body>Unfinished\n\`\`\``,
    ]) {
      const prompt = resultRevisionPrompt({ ...result, content }, [], 'Return the complete deliverable');
      expect(prompt).not.toContain('exactly one complete HTML document');
      expect(prompt).toContain(content);
      expect(prompt).toContain('Return the complete deliverable');
    }
  });
  it('requires an explicit available agent and owner request before any send', () => {
    const html = renderToStaticMarkup(createElement(ResultRevisionDialog, { result, feedback: [comment], workers: [], busy: false, onClose: () => {}, onSubmit: async () => { throw new Error('Rendering must never start a run'); } }));
    expect(html).toContain('Send revision request'); expect(html).toContain('Choose an agent');
    expect(html).toContain('disabled=""'); expect(html).toContain('current result stays unchanged');
  });
});
