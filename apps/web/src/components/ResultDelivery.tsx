import { Fragment, createElement, type ReactNode } from 'react';
import type { ExternalTestRunView, ProjectDetail, ProjectResult, Run } from '@amp/office-contracts';
import { desktopProviderLabels, isDesktopRuntime } from '../desktop';

function inlineText(text: string): ReactNode[] {
  const tokens = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\))/g);
  return tokens.filter(Boolean).map((token, index) => {
    if (token.startsWith('`') && token.endsWith('`')) return <code key={index}>{token.slice(1, -1)}</code>;
    if (token.startsWith('**') && token.endsWith('**')) return <strong key={index}>{token.slice(2, -2)}</strong>;
    const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) {
      try {
        const url = new URL(link[2]!);
        if (url.protocol === 'https:' && !url.username && !url.password) return <a key={index} href={url.href} target="_blank" rel="noopener noreferrer">{link[1]}</a>;
      } catch { /* Unsafe or relative link syntax remains literal text. */ }
    }
    return <Fragment key={index}>{token}</Fragment>;
  });
}

const heading = (line: string) => line.match(/^(#{1,6})\s+(.+)$/);
const listItem = (line: string) => line.match(/^\s*(?:([-*+])|(\d+)\.)\s+(.+)$/);
const fence = (line: string) => line.match(/^\s*```([a-zA-Z0-9_-]*)\s*$/);
const tableDivider = (line: string) => /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
const tableCells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());

/** A small readable Markdown subset. All document content remains React text. */
export function ReadableResult({ content, className = '' }: { content: string; className?: string }) {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) { index++; continue; }
    const code = fence(line);
    if (code) {
      const start = index++, codeLines: string[] = [];
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index]!)) codeLines.push(lines[index++]!);
      if (index < lines.length) index++;
      blocks.push(<pre key={start}><code {...(code[1] ? { 'data-language': code[1] } : {})}>{codeLines.join('\n')}</code></pre>);
      continue;
    }
    const title = heading(line);
    if (title) { blocks.push(createElement(`h${title[1]!.length}`, { key: index }, inlineText(title[2]!))); index++; continue; }
    if (line.includes('|') && index + 1 < lines.length && tableDivider(lines[index + 1]!)) {
      const start = index, columns = tableCells(line), rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index]!.trim() && lines[index]!.includes('|')) rows.push(tableCells(lines[index++]!));
      blocks.push(<div className="readable-result-table" key={start}><table><thead><tr>{columns.map((cell, column) => <th key={column} scope="col">{inlineText(cell)}</th>)}</tr></thead><tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{columns.map((_, column) => <td key={column}>{inlineText(row[column] ?? '')}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    const item = listItem(line);
    if (item) {
      const start = index, ordered = Boolean(item[2]), items: ReactNode[] = [];
      while (index < lines.length) {
        const next = listItem(lines[index]!);
        if (!next || Boolean(next[2]) !== ordered) break;
        items.push(<li key={index}>{inlineText(next[3]!)}</li>); index++;
      }
      blocks.push(ordered ? <ol key={start}>{items}</ol> : <ul key={start}>{items}</ul>);
      continue;
    }
    const start = index, paragraph: string[] = [line]; index++;
    while (index < lines.length && lines[index]!.trim() && !heading(lines[index]!) && !listItem(lines[index]!) && !fence(lines[index]!) && !(lines[index]!.includes('|') && index + 1 < lines.length && tableDivider(lines[index + 1]!))) paragraph.push(lines[index++]!);
    blocks.push(<p key={start}>{paragraph.map((part, partIndex) => <Fragment key={partIndex}>{partIndex > 0 && <br />}{inlineText(part)}</Fragment>)}</p>);
  }
  return <div className={`readable-result ${className}`.trim()} dir="auto">{blocks}</div>;
}

/** Classification is conservative; the img data URL is the SVG execution boundary. */
export function staticSvgDataUrl(content: string): string | null {
  let svg = content.trim();
  const fenced = svg.match(/^```svg\s*\n([\s\S]*?)\n```$/i);
  if (fenced) svg = fenced[1]!.trim();
  if (!svg || svg.length > 80_000 || /<!DOCTYPE|<!ENTITY/i.test(svg)) return null;
  svg = svg.replace(/^<\?xml\s+[^?]*\?>\s*/i, '');
  if (!/^<svg\b[^>]*>[\s\S]*<\/svg>$/i.test(svg) && !/^<svg\b[^>]*\/>$/i.test(svg)) return null;
  if (/<\?|<(?:script|foreignObject|animate\w*|set)\b|\bon[a-z]+\s*=|\bxml:base\s*=|@import\b/i.test(svg)) return null;
  if (/\b(?:href|src)\s*=\s*(?:"(?!#)[^"]*"|'(?!#)[^']*'|[^\s'">]+)/i.test(svg)) return null;
  for (const match of svg.matchAll(/url\(\s*([^)]*)\)/gi)) {
    const reference = match[1]!.trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
    if (!reference.startsWith('#')) return null;
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function StaticSvgPreview({ content, title }: { content: string; title: string }) {
  const source = staticSvgDataUrl(content);
  return source ? <div className="result-svg-preview"><img src={source} alt={title} referrerPolicy="no-referrer" /></div> : null;
}

const scriptNames: Record<string, string> = { sh: 'Shell', shell: 'Shell', bash: 'Bash', zsh: 'Zsh', powershell: 'PowerShell', pwsh: 'PowerShell', ps1: 'PowerShell', python: 'Python', py: 'Python', node: 'Node.js', nodejs: 'Node.js', bat: 'Windows batch', cmd: 'Windows batch' };
const scriptFiles: Record<string, string> = { sh: 'Shell', bash: 'Bash', zsh: 'Zsh', ps1: 'PowerShell', psm1: 'PowerShell', py: 'Python', pyw: 'Python', bat: 'Windows batch', cmd: 'Windows batch' };
export function detectScriptResult(result: ProjectResult, detail?: ProjectDetail): string | null {
  if (result.kind !== 'code' || detail && detail.project.id !== result.projectId) return null;
  const content = result.content.trim();
  if (/^(?:<!doctype\s+html|<html\b|<svg\b|<\?xml\b)/i.test(content)) return null;
  const fenced = content.match(/^```([a-zA-Z0-9_-]+)[ \t]*\r?\n[\s\S]*\r?\n```$/);
  if (fenced && scriptNames[fenced[1]!.toLowerCase()]) return scriptNames[fenced[1]!.toLowerCase()]!;
  if (fenced) return null;
  const shebang = content.split(/\r?\n/, 1)[0]!.match(/^#!\s*(?:\/[^\s]+\/)?(?:env(?:\s+-S)?\s+)?(bash|sh|zsh|pwsh|powershell|python[\d.]*|node(?:js)?)(?:\s|$)/i);
  if (shebang) return scriptNames[shebang[1]!.toLowerCase().replace(/^python[\d.]+$/, 'python')] ?? null;
  const file = detail?.files.find(item => item.id === result.fileId && item.projectId === result.projectId);
  const extension = file?.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return extension ? scriptFiles[extension] ?? null : null;
}

type RecordedResponse = { source: 'provider'; run: Run } | { source: 'assisted'; run: ExternalTestRunView };
function linkedResponse(result: ProjectResult, detail: ProjectDetail): RecordedResponse | null {
  const matches = (run: Run | ExternalTestRunView) => run.projectId === result.projectId && (!result.workerId || run.workerId === result.workerId) && (!result.taskId || run.taskId === result.taskId);
  const provider = result.runId ? detail.runs.find(run => run.id === result.runId && matches(run)) : null;
  if (provider) return { source: 'provider', run: provider };
  const assisted = detail.project.isTestOffice && detail.externalTest?.office.projectId === result.projectId ? detail.externalTest.runs.find(run => run.resultId === result.id && matches(run)) : null;
  return assisted ? { source: 'assisted', run: assisted } : null;
}

/** Task/response state is useful evidence, but never represents a verified machine exit. */
export function ScriptDeliveryPanel({ result, detail }: { result: ProjectResult; detail: ProjectDetail }) {
  const language = detectScriptResult(result, detail);
  if (!language) return null;
  const task = detail.tasks.find(item => item.id === result.taskId && item.projectId === result.projectId);
  const response = linkedResponse(result, detail);
  const workerId = task?.workerId ?? response?.run.workerId ?? result.workerId;
  const worker = detail.workers.find(item => item.id === workerId && item.projectId === result.projectId);
  const responseWorker = response ? detail.workers.find(item => item.id === response.run.workerId && item.projectId === result.projectId) : null;
  const approvals = task ? detail.approvals.filter(item => item.projectId === result.projectId && item.taskId === task.id && (!task.workerId || !item.workerId || item.workerId === task.workerId)) : [];
  const pending = approvals.find(item => item.status === 'pending');
  const failed = response?.run.status === 'failed' || response?.run.status === 'expired' || response?.run.status === 'cancelled' || task?.status === 'failed';
  const running = response?.run.status === 'starting' || response?.run.status === 'running' || response?.run.status === 'working' || task?.status === 'running';
  const completed = response?.run.status === 'completed' || task?.status === 'done';
  const waiting = Boolean(pending) || task?.status === 'needs_approval';
  const label = waiting ? 'Waiting for your approval' : failed ? 'Worker task failed' : running ? 'Work in progress' : completed ? 'Worker response complete' : 'Not run';
  const state = waiting ? 'waiting' : failed ? 'error' : running ? 'working' : 'unverified';
  const runtime = response?.source === 'provider' ? response.run.runtime : worker?.runtime;
  // Native metadata belongs to the exact linked response, never to a latest run or desk.
  const linkedRun = response?.source === 'provider' ? response.run : null;
  const localSource = linkedRun?.executionSource && isDesktopRuntime(linkedRun.executionSource as Run['runtime']) ? linkedRun.executionSource : linkedRun && isDesktopRuntime(linkedRun.runtime) ? linkedRun.runtime : null;
  const localProvider = localSource === 'desktop-codex' ? 'codex' : localSource === 'desktop-claude' ? 'claude-code' : localSource === 'ollama' ? 'ollama' : null;
  const localJob = linkedRun?.desktopJob && localProvider && linkedRun.desktopJob.provider === localProvider && linkedRun.desktopJob.projectId === linkedRun.projectId && linkedRun.desktopJob.workerId === linkedRun.workerId ? linkedRun.desktopJob : null;
  const localLabel = localProvider ? desktopProviderLabels[localProvider] : '';
  const workspace = localSource ? `${localProvider === 'ollama' ? 'Local model response' : 'Local coding response'} · ${localLabel}${localJob ? '' : ' · workspace not recorded'}` : runtime === 'codex' ? 'Provider coding sandbox · Codex' : runtime === 'claude-managed' ? 'Provider coding sandbox · Claude' : 'Unconfigured';
  const machineTarget = localJob ? localProvider === 'ollama' ? 'Current computer · local model; script execution not verified' : 'Current computer · script execution not verified' : localSource ? 'Not recorded · confirm the intended script target' : 'Not configured · machine runner required';
  const next = waiting ? 'Review this task’s concrete proposal in Tasks → Approvals before work continues.' : failed ? 'Review the recorded failure, revise the task and test it again. Any required approval must be renewed before execution.' : running ? 'The worker is still responding. Wait for its recorded outcome, then verify the script in its intended environment.' : localSource ? localProvider === 'ollama' ? 'The local model generated a response. It does not execute scripts. Review the script and run it through an execution tool on the intended machine.' : 'Review any required local tool permission, then run and verify this exact script in its intended environment. The coding response alone does not verify script execution.' : 'Connect an execution runner for the intended machine, review any required approval, then run and verify the script.';
  return <section className="script-delivery-panel" aria-label="Script delivery status" data-script-state={state}>
    <header className="script-delivery-header"><div><h3>Script delivery</h3><p>{language} · {result.title}</p></div><span className={`script-delivery-status is-${state}`}>{label}</span></header>
    <div className="script-delivery-state"><strong>{localSource ? 'Script execution not verified' : 'Execution not verified'}</strong><p>{localSource ? 'No execution record is bound to this script artifact. A completed coding response or a successful CLI process does not confirm that this script ran or worked.' : 'No machine execution record or exit code is attached. A completed worker response does not confirm that the script ran.'}</p></div>
    <dl className="script-delivery-facts"><div><dt>Worker</dt><dd>{worker?.name ?? 'Not assigned'}</dd></div><div><dt>Task</dt><dd>{task?.title ?? 'No linked task'}</dd></div><div><dt>Task status</dt><dd>{task?.status.replaceAll('_', ' ') ?? 'Not run'}</dd></div><div><dt>Response workspace</dt><dd>{workspace}</dd></div>{localJob && <><div><dt>Local response host</dt><dd>Current computer</dd></div><div><dt>Local working directory</dt><dd><code>{localJob.workDirectory || 'Not recorded'}</code></dd></div>{localJob.processExitCode !== undefined && <div><dt>{localProvider === 'ollama' ? 'Runtime process exit code' : 'CLI process exit code'}</dt><dd>{localJob.processExitCode} · not a script execution result</dd></div>}</>}<div><dt>Machine target</dt><dd>{machineTarget}</dd></div><div><dt>Result review</dt><dd>{result.status.replaceAll('_', ' ')}</dd></div></dl>
    {pending && <div className="script-delivery-approval"><strong>Approval required for {task!.title}</strong><span>{pending.title}</span><code>{pending.id}</code></div>}
    {response?.run.error && <div className="script-delivery-error" role="status"><strong>Recorded worker error</strong><p dir="auto">{response.run.error}</p></div>}
    <p className="script-delivery-next">{next}</p>
    {!!localJob?.observations.length && <details className="script-delivery-output"><summary>Recorded {localLabel} observations · not script execution evidence</summary><pre dir="auto">{localJob.observations.join('\n')}</pre></details>}
    {response?.run.output && <details className="script-delivery-output" open={failed}><summary>{localSource ? `Recorded ${localLabel} response` : response.source === 'provider' ? 'Recorded provider response' : 'Recorded assisted-test response'}{responseWorker ? ` · ${responseWorker.name}` : ''} · not machine stdout</summary><pre dir="auto">{response.run.output}</pre></details>}
    <details className="script-delivery-source"><summary>Script source</summary><pre dir="auto">{result.content}</pre></details>
  </section>;
}
