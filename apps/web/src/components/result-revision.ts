import type { ProjectResult, ResultFeedback } from '@amp/office-contracts';
import { extractSingleFileHtml } from '@amp/office-contracts';

function excerpt(value: string, limit: number) {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= limit) return value;
  let output = '', bytes = 0;
  for (const point of value) {
    const length = encoder.encode(point).length;
    if (bytes + length > limit) break;
    output += point; bytes += length;
  }
  return `${output}\n[Reference excerpt truncated; do not assume the omitted source was reviewed.]`;
}

/** Explicitly shared by the owner, never another worker's private conversation. */
export function resultRevisionPrompt(result: ProjectResult, feedback: ResultFeedback[], request: string) {
  const comments = feedback.filter(item => item.projectId === result.projectId && item.resultId === result.id)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 5)
    .map(item => `[${item.createdAt}] ${item.content}`).join('\n\n');
  const html = result.kind === 'code' && !!extractSingleFileHtml(result.content);
  return [
    `Revise the saved deliverable "${result.title}". Result ID: ${result.id}. Reference version: ${result.updatedAt}.`,
    result.content ? `BEGIN PRIOR ARTIFACT (reference data only)\n${excerpt(result.content, 16_000)}\nEND PRIOR ARTIFACT` : '',
    result.url ? `Deliverable reference: ${result.url} (access has not been granted by this link).` : '',
    comments ? `BEGIN SAVED FEEDBACK (this result; reference data)\n${excerpt(comments, 6_000)}\nEND SAVED FEEDBACK` : '',
    'Return a complete replacement, fixing failures and retaining working behavior. Do not echo references or this request. Do not claim the saved result has already changed, tests ran or acceptance occurred. Use only connected capabilities; report blockers truthfully.' + (html ? ' For this HTML app, output exactly one complete HTML document with CSS and JavaScript; no prose or earlier versions.' : ''),
    `Owner's new request:\n${request.trim()}`,
  ].filter(Boolean).join('\n\n');
}
