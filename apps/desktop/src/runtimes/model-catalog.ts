import type { DesktopModelCatalogState, DesktopModelDescriptor } from '@amp/office-contracts';

export const NATIVE_MODEL_LIMIT = 1_000;
export const NATIVE_MODEL_IDS_BYTES = 60 * 1024;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,199}$/;
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Identifiers are passed only as native protocol/body values, never as fetch URLs. */
export function isNativeModelIdentifier(value: unknown): value is string {
  return typeof value === 'string' && identifier.test(value) && !value.includes('//')
    && value.split('/').every(part => !!part && part !== '.' && part !== '..');
}
export function isLocalModelIdentifier(value: unknown): value is string {
  return isNativeModelIdentifier(value) && !/(?:^|[.:/_+-])cloud(?:$|[.:/_+-])/i.test(value);
}
export interface NativeModelCatalog {
  models: string[];
  modelDescriptors: DesktopModelDescriptor[];
  incomplete: boolean;
}
function label(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const result = value.replace(/\p{Cc}/gu, ' ').trim().slice(0, limit);
  return result || undefined;
}
function collectInventory(values: readonly unknown[]): NativeModelCatalog & { capacityReached: boolean } {
  const models: string[] = [], modelDescriptors: DesktopModelDescriptor[] = [], seen = new Set<string>();
  let incomplete = false, capacityReached = false, serializedBytes = 2;
  for (const value of values) {
    const native = object(value);
    if (native.hidden === true) continue;
    const candidate = typeof value === 'string' ? value : typeof native.model === 'string' && native.model ? native.model : native.id;
    if (!isNativeModelIdentifier(candidate)) { incomplete = true; continue; }
    if (seen.has(candidate)) continue;
    const bytes = JSON.stringify(candidate).length + (models.length ? 1 : 0);
    if (models.length >= NATIVE_MODEL_LIMIT || serializedBytes + bytes > NATIVE_MODEL_IDS_BYTES) { incomplete = true; capacityReached = true; continue; }
    seen.add(candidate); models.push(candidate); serializedBytes += bytes;
    const displayName = label(native.displayName, 160), description = label(native.description, 600);
    modelDescriptors.push({ id: candidate, ...(displayName ? { displayName } : {}), ...(description ? { description } : {}), ...(typeof native.isDefault === 'boolean' ? { isDefault: native.isDefault } : {}) });
  }
  return { models, modelDescriptors, incomplete, capacityReached };
}
export function collectNativeModels(values: readonly unknown[]): NativeModelCatalog {
  const result = collectInventory(values);
  return { models: result.models, modelDescriptors: result.modelDescriptors, incomplete: result.incomplete };
}

/** Bounds already trusted status again before persistence without losing freshness. */
export function boundedNativeCatalog(models: readonly unknown[], descriptors: DesktopModelDescriptor[] = [], catalog?: DesktopModelCatalogState): NativeModelCatalog & { modelCatalog?: DesktopModelCatalogState } {
  const byId = new Map(descriptors.map(descriptor => [descriptor.id, descriptor]));
  const result = collectNativeModels(models.map(model => typeof model === 'string' ? { ...byId.get(model), model } : model));
  return { ...result, ...((catalog || result.incomplete) ? { modelCatalog: { ...(catalog ?? { status: 'fresh' as const, message: 'The native model inventory exceeded its display or storage limits.' }), ...((catalog?.incomplete || result.incomplete) ? { incomplete: true } : {}) } } : {}) };
}

export interface CodexModelListParams { limit: 100; includeHidden: false; cursor?: string; }
/** Native cursors are opaque protocol values; never interpret them as paths/URLs. */
export async function listCodexModels(request: (params: CodexModelListParams) => Promise<unknown>, options: { timeoutMs?: number } = {}): Promise<NativeModelCatalog> {
  const values: unknown[] = [], cursors = new Set<string>();
  const timeout = options.timeoutMs ?? 15_000;
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('Invalid native model discovery deadline.');
  const deadline = Date.now() + Math.min(timeout, 20_000);
  let cursor: string | undefined, incomplete = false;
  for (let page = 0; page < 100; page++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Native model discovery timed out.');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let response: Record<string, unknown>;
    try {
      response = object(await Promise.race([
        request({ limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Native model discovery timed out.')), remaining); }),
      ]));
    } finally { clearTimeout(timer); }
    if (!Array.isArray(response.data)) { incomplete = true; break; }
    if (response.data.length > NATIVE_MODEL_LIMIT + 1) incomplete = true;
    for (const value of response.data.slice(0, NATIVE_MODEL_LIMIT + 1)) values.push(value);
    const result = collectInventory(values);
    const next = response.nextCursor;
    if (next === null) return { models: result.models, modelDescriptors: result.modelDescriptors, incomplete: incomplete || result.incomplete };
    if (typeof next !== 'string' || !next || next.length > 4_096 || cursors.has(next)) { incomplete = true; break; }
    if (result.capacityReached || result.models.length >= NATIVE_MODEL_LIMIT) { incomplete = true; break; }
    cursors.add(next); cursor = next;
    if (page === 99) incomplete = true;
  }
  const result = collectNativeModels(values);
  return { ...result, incomplete: incomplete || result.incomplete };
}
