import type { Worker } from '@amp/office-contracts';

export interface DeskPosition {
  worker: Worker;
  x: number;
  z: number;
}

export interface OfficeLayout {
  width: number;
  depth: number;
  desks: DeskPosition[];
  overflow: Worker[];
}

/** Each project has its own room; large teams grow the room instead of sharing desks. */
export function createOfficeLayout(workers: readonly Worker[]): OfficeLayout {
  const ordered = [...workers].sort((a, b) => Number(b.isManager) - Number(a.isManager));
  const shown = ordered.slice(0, 48);
  const manager = shown.find((worker) => worker.isManager);
  const team = manager ? shown.filter((worker) => worker.id !== manager.id) : shown;
  const columns = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(Math.max(team.length, 1)))));
  const rows = Math.max(1, Math.ceil(team.length / columns));
  const width = Math.max(15.4, columns * 3.45 + 5.1);
  const depth = Math.max(13.2, (rows - 1) * 3.65 + (manager ? 10.7 : 7.5));
  const workingCenter = 2.15;
  const desks: DeskPosition[] = [];
  if (manager) desks.push({ worker: manager, x: workingCenter, z: -depth / 2 + 3.25 });
  for (let index = 0; index < team.length; index++) {
    const worker = team[index];
    if (!worker) continue;
    const column = index % columns;
    const row = Math.floor(index / columns);
    desks.push({
      worker,
      x: workingCenter + (column - (columns - 1) / 2) * 3.45,
      z: -depth / 2 + (manager ? 7.0 : 3.7) + row * 3.65,
    });
  }
  return { width, depth, desks, overflow: ordered.slice(48) };
}
