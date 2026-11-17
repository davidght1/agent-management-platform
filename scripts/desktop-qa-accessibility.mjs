// Public Playwright computed ARIA naming, not a complete WCAG/visual audit.
export async function productControlNames(frame, deadline = Date.now() + 30_000) {
  const controls = frame.locator('input:not([type=hidden]),textarea,select,button');
  const count = await controls.count();
  if (count > 60) throw new Error('Independent naming check exceeded its 60-control budget');
  const result = [];
  for (let index = 0; index < count; index++) {
    const control = controls.nth(index);
    if (!await control.isVisible()) continue;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Independent naming check reached its finite case deadline');
    const snapshot = await control.ariaSnapshotJSON({ mode: 'default', timeout: Math.min(5_000, remaining) });
    const nodes = Array.isArray(snapshot) ? snapshot : [snapshot];
    const node = nodes.find(node => node && typeof node === 'object' && typeof node.role === 'string' && node.role !== 'text');
    const name = node && typeof node.name === 'string' ? node.name.trim() : '';
    result.push({ index, role: node?.role ?? null, name, snapshot });
  }
  return result;
}
