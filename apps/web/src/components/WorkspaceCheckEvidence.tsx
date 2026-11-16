import { useEffect, useState } from 'react';
import type { DesktopWorkspaceEvidence, ProjectDetail, ProjectResult } from '@amp/office-contracts';

export interface LinkedWorkspaceChecks {
  runId: string;
  jobId: string;
  sourceSha256: string;
  evidence: DesktopWorkspaceEvidence[];
}

/** Only exact source bytes and exact run/job/task scope can attribute a workspace check. */
export function linkedWorkspaceChecks(result: ProjectResult, detail: ProjectDetail, contentSha256: string): LinkedWorkspaceChecks | null {
  if (detail.project.id !== result.projectId || !result.runId || !result.workerId || !/^[a-f0-9]{64}$/.test(contentSha256)) return null;
  const run = detail.runs.find(candidate => candidate.id === result.runId && candidate.projectId === result.projectId && candidate.workerId === result.workerId && candidate.taskId === result.taskId);
  const job = run?.desktopJob;
  if (!run || run.runtime !== 'ollama' || run.provider !== 'ollama' || run.executionSource && run.executionSource !== 'ollama' || !job || !job.workspaceTools || job.provider !== 'ollama' || job.id !== run.providerSessionId || job.projectId !== run.projectId || job.workerId !== run.workerId) return null;
  const paths = new Set((job.artifacts ?? []).filter(artifact => artifact.content === result.content && artifact.sha256 === contentSha256).map(artifact => artifact.path));
  if (!paths.size) return null;
  const evidence = (job.toolEvidence ?? []).filter(check => check.tool === 'check_html' && (check.kind === 'html-static' || check.kind === 'html-browser') && (check.status === 'passed' || check.status === 'failed') && check.sourceSha256 === contentSha256 && check.path && paths.has(check.path) && !!check.checks?.length);
  return evidence.length ? { runId: run.id, jobId: job.id, sourceSha256: contentSha256, evidence } : null;
}

export function WorkspaceCheckEvidenceView({ linked }: { linked: LinkedWorkspaceChecks }) {
  return <section className="script-delivery-panel workspace-check-evidence" aria-label="Workspace verification evidence">
    <header className="script-delivery-header"><div><h3>Recorded workspace checks</h3><p>These checks match the exact saved source and its linked local run.</p></div></header>
    <div className="script-delivery-state"><strong>Recorded checks, within the scope below</strong><p>Static checks inspect document format and script syntax. Browser checks cover only their recorded interactions and assertions. Product behavior beyond those checks and owner acceptance remain separate.</p></div>
    <dl className="script-delivery-facts"><div><dt>Linked run</dt><dd><code>{linked.runId}</code></dd></div><div><dt>Local job</dt><dd><code>{linked.jobId}</code></dd></div><div><dt>Checked source SHA-256</dt><dd><code>{linked.sourceSha256}</code></dd></div></dl>
    {linked.evidence.map(check => {
      const passed = check.status === 'passed' && !!check.checks?.length && check.checks.every(item => item.passed);
      return <details className="script-delivery-output" open={!passed} key={check.id}><summary>{passed ? 'Passed' : 'Needs attention'} · {check.kind === 'html-browser' ? 'Static and declared browser checks' : 'Static checks only'} · {check.path}</summary><p dir="auto">{check.summary}</p><ul>{check.checks?.map((item, index) => <li key={`${check.id}-${index}`}><strong>{item.passed ? 'Passed' : 'Failed'} · {item.name}</strong>{item.message && <p dir="auto">{item.message}</p>}</li>)}</ul><time dateTime={check.createdAt}>{new Date(check.createdAt).toLocaleString()}</time></details>;
    })}
  </section>;
}

export function WorkspaceCheckEvidence({ result, detail }: { result: ProjectResult; detail: ProjectDetail }) {
  const [source, setSource] = useState<{ content: string; sha256: string } | null>(null);
  useEffect(() => {
    let current = true;
    setSource(null);
    if (!result.runId || !result.workerId || result.content.length > 400_000) return;
    void (async () => {
      try {
        const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(result.content));
        const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        if (current) setSource({ content: result.content, sha256 });
      } catch { /* Without a verified source hash, no check evidence is attributed. */ }
    })();
    return () => { current = false; };
  }, [result.id, result.runId, result.workerId, result.content]);
  const linked = source?.content === result.content ? linkedWorkspaceChecks(result, detail, source.sha256) : null;
  return linked ? <details className="result-source-details"><summary>View recorded checks for this version</summary><WorkspaceCheckEvidenceView linked={linked} /></details> : null;
}
