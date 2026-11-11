export interface OllamaModelMetadata {
  remote: boolean;
  capabilities: string[] | null;
  family: string;
  thinkingValues: Array<string | boolean> | null;
}
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown) => typeof value === 'string' ? value : '';
export function ollamaRemote(value: Record<string, unknown>) { return !!string(value.remote_model) || !!string(value.remote_host); }
export function ollamaMetadata(value: unknown): OllamaModelMetadata {
  const metadata = object(value), thinking = object(metadata.thinking);
  return {
    remote: ollamaRemote(metadata),
    capabilities: Array.isArray(metadata.capabilities) ? metadata.capabilities.filter((entry): entry is string => typeof entry === 'string').slice(0, 30) : null,
    family: string(object(metadata.details).family).toLowerCase(),
    thinkingValues: Array.isArray(thinking.values) ? thinking.values.filter((entry): entry is string | boolean => typeof entry === 'string' || typeof entry === 'boolean').slice(0, 20) : null,
  };
}
/** Capability and real model-family metadata, never a guessed tag-name promise. */
export function ollamaThinking(metadata: OllamaModelMetadata): { think?: false | 'low' } {
  if (!metadata.capabilities?.includes('thinking')) return {};
  const family = metadata.family.replaceAll('-', '').replaceAll('_', '');
  const value = family.startsWith('qwen3') ? false : family === 'gptoss' ? 'low' : undefined;
  if (value === undefined || metadata.thinkingValues && !metadata.thinkingValues.includes(value)) return {};
  return { think: value };
}

/** The same digest may emit many events; each event replaces that blob's counters. */
export function ollamaPullProgress() {
  const layers = new Map<string, { completed: number; total: number }>();
  const bytes = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  return (event: Record<string, unknown>) => {
    const completed = bytes(event.completed), total = bytes(event.total);
    if (completed !== undefined || total !== undefined) {
      const digest = string(event.digest).slice(0, 200) || 'unidentified-current-layer';
      if (!layers.has(digest) && layers.size >= 200) throw new Error('Too many model layers.');
      const previous = layers.get(digest) ?? { completed: 0, total: 0 };
      const next = { completed: completed ?? previous.completed, total: total ?? previous.total };
      if (next.total > 0) next.completed = Math.min(next.completed, next.total);
      layers.set(digest, next);
    }
    return [...layers.values()].reduce((result, layer) => ({ completed: result.completed + layer.completed, total: result.total + layer.total }), { completed: 0, total: 0 });
  };
}

/** Share a single bounded metadata lane across simultaneous status requests. */
export function concurrencyLimit(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(action: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>(ready => queue.push(ready));
    else active++;
    try { return await action(); }
    finally { const next = queue.shift(); if (next) next(); else active--; }
  };
}
