import type { Worker, WorkerStatus } from '@amp/office-contracts';

export type OfficeCameraPreset = 'overview' | 'team' | 'manager' | 'lounge';
export type OfficeZoneId = 'manager' | 'lounge' | 'focus' | 'meeting' | 'engagement' | 'pantry' | 'reception' | 'team';
export interface OfficePoint { x: number; z: number; }
export interface OfficeZone extends OfficePoint { id: OfficeZoneId; label: string; width: number; depth: number; }

export interface DeskPosition {
  worker: Worker;
  x: number;
  z: number;
  restX: number;
  restZ: number;
  reviewX: number;
  reviewZ: number;
  exitPath: OfficePoint[];
  workspaceExact: boolean;
}

export interface WorkerPlacement {
  x: number;
  z: number;
  rotation: number;
  pose: 'seated' | 'standing';
  location: 'desk' | 'lounge' | 'review';
}

/** Locations are a visual projection of the real status, never a new runtime state. */
export function getWorkerPlacement(desk: DeskPosition, status: WorkerStatus): WorkerPlacement {
  if (status === 'idle' || status === 'paused') return {
    x: desk.restX, z: desk.restZ, rotation: Math.PI - 0.22,
    pose: 'standing', location: 'lounge',
  };
  if (status === 'waiting_approval') return {
    x: desk.reviewX, z: desk.reviewZ, rotation: -0.55,
    pose: 'standing', location: 'review',
  };
  return { x: desk.x, z: desk.z + 0.94, rotation: 0, pose: 'seated', location: 'desk' };
}

export interface OfficeLayout {
  width: number;
  depth: number;
  desks: DeskPosition[];
  workstations: OfficePoint[];
  zones: OfficeZone[];
  loungeLaneX: number;
  overflow: Worker[];
}

/** Known workspace identifiers reserve their actual numbered bench position. */
export function getWorkspaceSlot(workspace: string | undefined): number | null {
  const match = /^A-(0[1-9]|[1-3]\d|4[0-8])$/i.exec(workspace?.trim() ?? '');
  return match ? Number(match[1]) - 1 : null;
}

function orderWorkers(a: Worker, b: Worker): number {
  const managerOrder = cabinPriority(b) - cabinPriority(a);
  if (managerOrder) return managerOrder;
  const aSlot = getWorkspaceSlot(a.workspace), bSlot = getWorkspaceSlot(b.workspace);
  if (aSlot !== bSlot) return (aSlot ?? 100) - (bSlot ?? 100);
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

function usesCabin(worker: Worker): boolean {
  return cabinPriority(worker) > 0;
}

function cabinPriority(worker: Worker): number {
  const workspace = worker.workspace?.trim() ?? '';
  return /^CEO(?: Desk)?$/i.test(workspace) ? 2 : worker.isManager && !workspace ? 1 : 0;
}

/** A complete office plan exists even for a small team, with vacant bench seats to grow into. */
export function createOfficeLayout(workers: readonly Worker[], priorityWorkerId?: string | null): OfficeLayout {
  const ordered = [...workers].sort(orderWorkers);
  const shown = ordered.slice(0, 48);
  const priority = priorityWorkerId ? ordered.find((worker) => worker.id === priorityWorkerId) : undefined;
  if (priority && !shown.some((worker) => worker.id === priority.id)) {
    let replaceIndex = shown.length - 1;
    while (replaceIndex >= 0 && shown[replaceIndex] && usesCabin(shown[replaceIndex]!)) replaceIndex--;
    if (replaceIndex >= 0) { shown[replaceIndex] = priority; shown.sort(orderWorkers); }
  }
  const manager = shown.find(usesCabin);
  const team = manager ? shown.filter((worker) => worker.id !== manager.id) : shown;
  const columns = 4;
  const slots = new Map<string, number>(), occupied = new Set<number>();
  for (const worker of team) {
    const slot = getWorkspaceSlot(worker.workspace);
    if (slot !== null && !occupied.has(slot)) { slots.set(worker.id, slot); occupied.add(slot); }
  }
  for (const worker of team) if (!slots.has(worker.id)) {
    let slot = 0; while (occupied.has(slot)) slot++;
    slots.set(worker.id, slot); occupied.add(slot);
  }
  const requiredStations = Math.max(team.length, ...[...occupied].map((slot) => slot + 1), 0);
  const rows = Math.max(3, Math.ceil(requiredStations / columns));
  const width = 31.8;
  const depth = 27.6 + (rows - 3) * 3.6;
  const back = -depth / 2, front = depth / 2;
  const loungeLaneX = -8.05;
  const zones: OfficeZone[] = [
    { id: 'manager', label: 'Manager cabin', x: -12.05, z: back + 3.9, width: 6.6, depth: 6.8 },
    { id: 'lounge', label: 'Lounge', x: -12.05, z: front - 4.25, width: 6.6, depth: 6.8 },
    { id: 'focus', label: 'Focus room', x: -3.75, z: front - 4.25, width: 7.0, depth: 6.8 },
    { id: 'meeting', label: 'Meeting room', x: 8.65, z: front - 4.25, width: 12.5, depth: 6.8 },
    { id: 'engagement', label: 'Relax & recharge', x: -0.2, z: back + 3.5, width: 14.3, depth: 6.2 },
    { id: 'pantry', label: 'Pantry', x: 12.1, z: back + 3.7, width: 6.3, depth: 6.6 },
    { id: 'reception', label: 'Reception', x: 1.2, z: front - 2.8, width: 2.5, depth: 3.6 },
    { id: 'team', label: 'Team floor', x: -0.3, z: back + 9.2 + (rows - 1) * 1.8, width: 13.6, depth: rows * 3.6 },
  ];
  const workstations: OfficePoint[] = [];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    workstations.push({ x: -5.4 + column * 3.4, z: back + 9.2 + row * 3.6 });
  }
  // Six relaxed positions surround the lounge furniture. Further teammates use the clear left gallery.
  const loungePositions: OfficePoint[] = [
    { x: -10.0, z: front - 5.8 }, { x: -12.1, z: front - 6.55 }, { x: -13.8, z: front - 6.3 },
    { x: -9.7, z: front - 3.45 }, { x: -10.0, z: front - 1.9 }, { x: -12.1, z: front - 2.15 },
  ];
  const desks: DeskPosition[] = [];
  function addDesk(worker: Worker, x: number, z: number, inCabin = false, workspaceExact = false) {
    const index = desks.length;
    const extraIndex = index - loungePositions.length;
    const rest = loungePositions[index] ?? { x: -14.3 + (extraIndex % 3) * 1.9, z: front - 9.2 - Math.floor(extraIndex / 3) * 2.25 };
    const sideX = x + (inCabin ? 1.65 : 1.43);
    const exitPath = inCabin
      ? [{ x: sideX, z: z + 1.7 }, { x: -9.55, z: back + 6.3 }, { x: -9.55, z: back + 7.85 }, { x: loungeLaneX, z: back + 8.1 }]
      : [{ x: sideX, z: z + 1.75 }, { x: sideX, z: z + 2.25 }, { x: loungeLaneX, z: z + 2.25 }];
    desks.push({ worker, x, z, restX: rest.x, restZ: rest.z, reviewX: x + (inCabin ? 1.6 : 1.38), reviewZ: z + 0.98, exitPath, workspaceExact });
  }
  if (manager) addDesk(manager, -12.05, back + 3.2, true, /^CEO(?: Desk)?$/i.test(manager.workspace?.trim() ?? ''));
  team.forEach((worker) => {
    const slot = slots.get(worker.id); const station = slot === undefined ? undefined : workstations[slot];
    if (station) addDesk(worker, station.x, station.z, false, getWorkspaceSlot(worker.workspace) === slot);
  });
  const visibleIds = new Set(shown.map((worker) => worker.id));
  return { width, depth, desks, workstations, zones, loungeLaneX, overflow: ordered.filter((worker) => !visibleIds.has(worker.id)) };
}
