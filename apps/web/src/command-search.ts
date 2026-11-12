export type CommandTarget = { kind: 'organization' | 'worker' | 'task' | 'page'; id: string };

export function firstCommandTarget(matches: { projects: { id: string }[]; workers: { id: string }[]; tasks: { id: string }[]; pages: { id: string }[] }): CommandTarget | null {
  for (const [key, kind] of [['projects', 'organization'], ['workers', 'worker'], ['tasks', 'task'], ['pages', 'page']] as const) {
    const first = matches[key][0];
    if (first) return { kind, id: first.id };
  }
  return null;
}

/** Keyboard and pointer actions share the same exact-resource dispatch. */
export function activateCommandTarget(target: CommandTarget | null, actions: { organization: (id: string) => void; worker: (id: string) => void; task: (id: string) => void; page: (id: string) => void }) {
  if (target) actions[target.kind](target.id);
}
