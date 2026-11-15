import { isIncompleteOutputWarning, type ProjectDetail, type Run } from '@amp/office-contracts';

export interface OfficeAlert {
  key: string;
  kind: 'approval' | 'provider_action' | 'error';
  workerId: string | null;
  workerName: string;
  title: string;
  detail: string;
}

/** System notices are derived only from this office's recorded approvals and run outcomes. */
export function officeAlerts(detail: ProjectDetail): OfficeAlert[] {
  const projectId = detail.project.id;
  const workers = detail.workers.filter(worker => worker.projectId === projectId);
  const byWorker = new Map(workers.map(worker => [worker.id, worker]));
  const pending: OfficeAlert[] = detail.approvals
    .filter(approval => approval.projectId === projectId && approval.status === 'pending')
    .map(approval => ({
      key: `approval:${approval.id}`,
      kind: 'approval',
      workerId: approval.workerId && byWorker.has(approval.workerId) ? approval.workerId : null,
      workerName: byWorker.get(approval.workerId ?? '')?.name ?? 'Office task',
      title: approval.title,
      detail: approval.description || 'This task is waiting for your approval.',
    }));
  const latestRuns = new Map<string, Run>();
  for (const run of detail.runs) {
    if (run.projectId !== projectId || !byWorker.has(run.workerId)) continue;
    const previous = latestRuns.get(run.workerId);
    if (!previous || Date.parse(run.createdAt) > Date.parse(previous.createdAt)) latestRuns.set(run.workerId, run);
  }
  const errors: OfficeAlert[] = [];
  const providerActions: OfficeAlert[] = [];
  for (const worker of workers) {
    const run = latestRuns.get(worker.id);
    if (worker.status === 'waiting_approval' && run && (run.status === 'running' || run.status === 'starting')) {
      providerActions.push({ key: `run:${run.id}:provider-action`, kind: 'provider_action', workerId: worker.id, workerName: worker.name, title: 'Provider action required', detail: run.error || 'This run is waiting for an action at the model provider. Open the worker to review the requirement.' });
    }
    if (run?.status === 'completed' && isIncompleteOutputWarning(run.error)) {
      errors.push({ key: `run:${run.id}:incomplete`, kind: 'error', workerId: worker.id, workerName: worker.name, title: 'Response incomplete', detail: run.error! });
      continue;
    }
    if (worker.status !== 'error' && run?.status !== 'failed') continue;
    errors.push({
      key: run?.status === 'failed' ? `run:${run.id}:failed` : `worker:${worker.id}:${run?.id ?? 'state'}:error`,
      kind: 'error',
      workerId: worker.id,
      workerName: worker.name,
      title: run?.status === 'failed' ? 'A run needs attention' : 'Worker needs attention',
      detail: run?.status === 'failed' && run.error ? run.error : 'This worker reported an error. Open its workspace to review the latest status.',
    });
  }
  return [...pending, ...providerActions, ...errors];
}
