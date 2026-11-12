import { useRef, useState, type FormEvent } from 'react';
import type { ProjectResult, ResultFeedback, Worker } from '@amp/office-contracts';
import { Field, Modal } from './ui';
import { resultRevisionPrompt } from './result-revision';

export function ResultRevisionDialog({ result, feedback, workers, busy, onClose, onSubmit }: {
  result: ProjectResult; feedback: ResultFeedback[]; workers: Worker[]; busy: boolean;
  onClose: () => void; onSubmit: (workerId: string, content: string, requestId: string) => Promise<boolean>;
}) {
  const eligible = workers.filter(worker => worker.projectId === result.projectId);
  const [workerId, setWorkerId] = useState(result.workerId ?? '');
  const [request, setRequest] = useState('');
  const [error, setError] = useState('');
  const pending = useRef<{ key: string; id: string } | null>(null);
  const worker = eligible.find(item => item.id === workerId);
  const content = resultRevisionPrompt(result, feedback, request);
  const bytes = new TextEncoder().encode(content).length;
  const available = worker?.connectionId && worker.model && worker.status !== 'paused' && worker.status !== 'working';
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!request.trim() || !available || busy || bytes > 32_000) return;
    const key = JSON.stringify([workerId, content]);
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    if (!await onSubmit(workerId, content, pending.current.id)) setError('The revision request was not confirmed. Your instructions are preserved; retrying this unchanged request keeps its identity.');
  }
  return <Modal title="Request a revision" subtitle="Send the saved artifact and feedback to an agent for a new response." onClose={onClose} wide>
    <form className="dialog-form" onSubmit={event => { void submit(event); }}>
      <p>This sends a new request to the selected agent. Its model usage and native tool approvals apply. The current result stays unchanged until you save and review a replacement.</p>
      <Field label="Revision agent"><select value={workerId} onChange={event => setWorkerId(event.target.value)} required><option value="">Choose an agent</option>{eligible.map(item => <option key={item.id} value={item.id}>{item.name} · {item.model || 'No model connected'}</option>)}</select></Field>
      <Field label="Requested improvement"><textarea autoFocus required rows={5} maxLength={6_000} value={request} onChange={event => setRequest(event.target.value)} placeholder="Describe the expected behavior and what failed when you tried the product." /></Field>
      {worker && !available && <p className="inline-warning">Choose an available agent with a connected model. Resume paused agents and finish active work first.</p>}
      <details><summary>Review the complete request</summary><pre className="result-content" dir="auto">{content}</pre></details>
      <small>{bytes.toLocaleString()} / 32,000 bytes. Artifact and feedback excerpts are explicitly labelled if shortened.</small>
      {error && <p role="status" className="inline-warning">{error}</p>}
      <div className="modal-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={busy || !available || !request.trim() || bytes > 32_000}>Send revision request</button></div>
    </form>
  </Modal>;
}
