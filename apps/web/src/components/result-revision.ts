import type { ProjectResult, ResultFeedback } from '@amp/office-contracts';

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
  return [
    `Revise the saved deliverable "${result.title}". Result ID: ${result.id}. Reference version: ${result.updatedAt}.`,
    `Owner's new request:\n${request.trim()}`,
    comments ? `Saved owner feedback on this result (bounded reference data):\n${excerpt(comments, 6_000)}` : '',
    result.content ? `Prior artifact/source (bounded reference data):\n${excerpt(result.content, 16_000)}` : '',
    result.url ? `Deliverable reference: ${result.url} (access has not been granted by this link).` : '',
    'Return a new, complete deliverable that addresses the owner request. Preserve working functionality. Do not claim the saved result has already changed, that tests ran, or that the new version was accepted. Use only capabilities actually connected to your runtime. If this is a single-file HTML app, return its complete HTML, CSS and JavaScript so it can be reviewed in Results. Explain any blocker rather than claiming success.',
  ].filter(Boolean).join('\n\n');
}
