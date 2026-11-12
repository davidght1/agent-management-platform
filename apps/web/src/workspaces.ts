export const numberedWorkspaces = Array.from({ length: 48 }, (_, index) => `A-${String(index + 1).padStart(2, '0')}`);

export function getWorkspaceSlot(workspace: string | undefined): number | null {
  const index = numberedWorkspaces.indexOf(workspace?.trim().toUpperCase() ?? '');
  return index < 0 ? null : index;
}

export function approximateWorkspace(workspace: string | undefined): boolean {
  return !!workspace?.trim() && !/^CEO(?: Desk)?$/i.test(workspace.trim()) && getWorkspaceSlot(workspace) === null;
}
