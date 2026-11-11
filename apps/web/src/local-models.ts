import type { DesktopHardware, DesktopModelCatalogEntry, DesktopModelPack } from '@amp/office-contracts';

export type LocalModelOption = DesktopModelCatalogEntry;
export type LocalModelPackOption = DesktopModelPack;
export type LocalHardwareSummary = Partial<DesktopHardware>;

export interface LocalModelFilters {
  search: string;
  category: string;
  size: 'all' | 'small' | 'medium' | 'large' | 'very-large';
  installedOnly: boolean;
  fitsMemoryOnly: boolean;
  sort: 'recommended' | 'size' | 'name';
}

export const localModelCategoryLabels: Record<string, string> = {
  coding: 'Coding', reasoning: 'Reasoning', general: 'Everyday tasks', multilingual: 'Languages',
};

export function localModelSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Size not reported';
  return bytes < 1_000_000_000 ? `${Math.round(bytes / 1_000_000)} MB` : `${(bytes / 1_000_000_000).toFixed(bytes < 10_000_000_000 ? 1 : 0)} GB`;
}

export function installedLocalModel(tag: string, installed: readonly string[]): boolean {
  return installed.includes(tag) || (!tag.includes(':') && installed.includes(`${tag}:latest`));
}

export function modelMemoryFit(model: LocalModelOption, hardware?: LocalHardwareSummary): 'suggested' | 'limited' | 'unknown' {
  if (!hardware?.totalMemoryBytes || !model.recommendedRamGb) return 'unknown';
  return hardware.totalMemoryBytes / 1024 ** 3 >= model.recommendedRamGb ? 'suggested' : 'limited';
}

export function filterLocalModels(models: readonly LocalModelOption[], filters: LocalModelFilters, installed: readonly string[], hardware?: LocalHardwareSummary): LocalModelOption[] {
  const words = filters.search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return models.filter(model => {
    const text = [model.name, model.family, model.tag, model.description, model.license, ...model.categories].join(' ').toLocaleLowerCase();
    const size = model.downloadBytes / 1_000_000_000;
    return words.every(word => text.includes(word))
      && (filters.category === 'all' || model.categories.some(category => category === filters.category))
      && (filters.size === 'all' || filters.size === 'small' && size <= 2 || filters.size === 'medium' && size > 2 && size <= 6 || filters.size === 'large' && size > 6 && size <= 12 || filters.size === 'very-large' && size > 12)
      && (!filters.installedOnly || installedLocalModel(model.tag, installed))
      && (!filters.fitsMemoryOnly || modelMemoryFit(model, hardware) === 'suggested');
  }).sort((left, right) => {
    if (filters.sort === 'name') return left.name.localeCompare(right.name) || left.downloadBytes - right.downloadBytes;
    if (filters.sort === 'recommended') {
      const installedOrder = Number(installedLocalModel(right.tag, installed)) - Number(installedLocalModel(left.tag, installed));
      if (installedOrder) return installedOrder;
      const fitOrder = Number(modelMemoryFit(right, hardware) === 'suggested') - Number(modelMemoryFit(left, hardware) === 'suggested');
      if (fitOrder) return fitOrder;
    }
    return left.downloadBytes - right.downloadBytes || left.name.localeCompare(right.name);
  });
}

export function localPackSummary(pack: LocalModelPackOption, models: readonly LocalModelOption[], installed: readonly string[]) {
  const ids = [...new Set(pack.modelIds)];
  const selected = ids.map(id => models.find(model => model.id === id)).filter((model): model is LocalModelOption => !!model);
  const missing = selected.filter(model => !installedLocalModel(model.tag, installed));
  return {
    models: selected,
    missing,
    downloadBytes: missing.reduce((total, model) => total + model.downloadBytes, 0),
    recommendedRamGb: Math.max(0, ...selected.map(model => model.recommendedRamGb)),
    complete: selected.length > 0 && selected.length === pack.modelIds.length && missing.length === 0,
    valid: selected.length > 0 && selected.length === pack.modelIds.length && selected.length <= 8,
  };
}

export function safeLocalModelSource(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
