import { Check, ChevronDown, Code2, Cpu, Download, ExternalLink, HardDrive, Layers3, Lightbulb, Search, Sparkles, Zap } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { DesktopModelCatalogResponse, DesktopModelDownload, DesktopStatus } from '@amp/office-contracts';
import { api } from '../api';
import { Badge, Spinner } from './ui';
import { filterLocalModels, installedLocalModel, localModelCategoryLabels, localModelSize, localPackSummary, modelMemoryFit, safeLocalModelSource, type LocalHardwareSummary, type LocalModelFilters, type LocalModelOption, type LocalModelPackOption } from '../local-models';

export interface LocalModelCatalogViewProps {
  models: LocalModelOption[];
  packs: LocalModelPackOption[];
  installed: string[];
  chatAvailable: string[];
  downloads: DesktopModelDownload[];
  hardware?: LocalHardwareSummary;
  catalogDate?: string;
  ready: boolean;
  busy: boolean;
  onDownload: (model: string) => Promise<void>;
  onDownloadPack: (packId: string) => Promise<void>;
}

const initialFilters: LocalModelFilters = { search: '', category: 'all', size: 'all', installedOnly: false, fitsMemoryOnly: false, sort: 'recommended' };
const categoryIcon = (categories: string[]) => categories.includes('coding') ? Code2 : categories.includes('reasoning') ? Lightbulb : Sparkles;

export function LocalModelCatalogView({ models, packs, installed, chatAvailable, downloads, hardware, catalogDate, ready, busy, onDownload, onDownloadPack }: LocalModelCatalogViewProps) {
  const [filters, setFilters] = useState<LocalModelFilters>(initialFilters);
  const [pageSize, setPageSize] = useState(12);
  const updateFilter = <K extends keyof LocalModelFilters>(key: K, value: LocalModelFilters[K]) => { setFilters(current => ({ ...current, [key]: value })); setPageSize(12); };
  const categories = [...new Set(models.flatMap(model => model.categories))];
  const shown = filterLocalModels(models, filters, installed, hardware);
  const downloading = downloads.some(download => download.status === 'downloading' || download.status === 'queued');
  const packSummaries = packs.map(pack => ({ pack, summary: localPackSummary(pack, models, installed) }));
  const recommendedPack = hardware?.totalMemoryBytes ? [...packSummaries].filter(({ summary }) => summary.valid && hardware.totalMemoryBytes! / 1024 ** 3 >= summary.recommendedRamGb).sort((left, right) => right.summary.recommendedRamGb - left.summary.recommendedRamGb)[0]?.pack.id : null;
  return <section className="local-model-catalog" aria-label="Free local model library">
    <header className="local-model-heading"><div className="local-model-heading-icon"><Layers3 size={25} /></div><div><div className="local-model-eyebrow">YOUR COMPUTER. YOUR MODELS.</div><h2>Free local model library</h2><p>Download once and chat offline. No account, API key or paid plan required. Model weights stay installed on this computer until you remove them in Ollama.</p></div><Badge tone={chatAvailable.length ? 'green' : 'neutral'}>{installed.length} installed · {chatAvailable.length} chat-ready</Badge></header>
    <div className="local-model-context"><span><HardDrive size={15} />{hardware?.totalMemoryBytes ? `${Math.round(hardware.totalMemoryBytes / 1024 ** 3)} GB system RAM` : 'Hardware information unavailable'}</span>{!!hardware?.cpuCount && <span><Cpu size={15} />{hardware.cpuCount} CPU threads</span>}{hardware?.freeDiskBytes !== undefined && <span>{localModelSize(hardware.freeDiskBytes)} free on app data volume</span>}<small>RAM estimates cover one model. Larger context and parallel workers need more memory. GPU capacity is not detected here. Speed depends on your CPU/GPU; Ollama may store its models on a different volume.</small></div>
    {!ready && <div className="inline-warning" role="status">Set up or start the local engine in Local engine & updates above to download and use these models. The library remains available to browse.</div>}
    <div className="local-model-packs-heading"><div><h3>Choose a starting pack</h3><p>Each pack shows its models and estimated download before you start. Install one pack or choose individual models below.</p></div><span>Choose new models · tracked tags can update automatically</span></div>
    <div className="local-model-packs">{packSummaries.map(({ pack, summary }, index) => {
      const PackIcon = index === 0 ? Zap : index === 1 ? Sparkles : Cpu;
      return <article className={`local-model-pack${recommendedPack === pack.id ? ' is-recommended' : ''}`} key={pack.id}>
        <div className="local-model-pack-top"><span><PackIcon size={19} /></span>{recommendedPack === pack.id && <Badge tone="violet">Suggested for your RAM</Badge>}</div><h4>{pack.name}</h4><p>{pack.description}</p><ul>{summary.models.map(model => <li key={model.id}><span>{model.name}</span>{installedLocalModel(model.tag, installed) && <Check size={13} aria-label="Installed" />}</li>)}</ul>
        <div className="local-model-pack-facts"><span><Download size={12} />{summary.complete ? 'Models installed' : `≈ ${localModelSize(summary.downloadBytes)} download`}</span><span>{summary.recommendedRamGb ? `${summary.recommendedRamGb}+ GB RAM suggested` : 'RAM estimate unavailable'}</span></div>
        <button className={`button ${recommendedPack === pack.id ? 'button-primary' : 'button-ghost'}`} disabled={busy || downloading || !ready || !summary.valid || summary.complete} onClick={() => { void onDownloadPack(pack.id); }}>{summary.complete ? <><Check size={14} />Pack installed</> : <><Download size={14} />Download {pack.name.toLowerCase()}</>}</button>
      </article>;
    })}</div>
    <div className="local-model-browser-heading"><div><h3>Find the right model for the job</h3><p>This Office connection supports text conversations. Image input, embeddings and local tool execution are not provided by this adapter.</p></div>{catalogDate && <small>Catalog reviewed {catalogDate}</small>}</div>
    <div className="local-model-toolbar"><label className="local-model-search"><Search size={16} /><input type="search" aria-label="Search local models" placeholder="Search models, uses, families or licences…" value={filters.search} onChange={event => updateFilter('search', event.target.value)} /></label><label className="local-model-select"><span>Download size</span><select aria-label="Filter models by download size" value={filters.size} onChange={event => updateFilter('size', event.target.value as LocalModelFilters['size'])}><option value="all">Any size</option><option value="small">Up to 2 GB</option><option value="medium">2–6 GB</option><option value="large">6–12 GB</option><option value="very-large">Over 12 GB</option></select></label><label className="local-model-select"><span>Sort</span><select aria-label="Sort local models" value={filters.sort} onChange={event => updateFilter('sort', event.target.value as LocalModelFilters['sort'])}><option value="recommended">Installed &amp; RAM fit</option><option value="size">Smallest download</option><option value="name">Name A–Z</option></select></label></div>
    <div className="local-model-filters"><div role="group" aria-label="Model uses">{['all', ...categories].map(category => <button className={filters.category === category ? 'is-selected' : ''} aria-pressed={filters.category === category} key={category} onClick={() => updateFilter('category', category)}>{category === 'all' ? 'All uses' : localModelCategoryLabels[category] ?? category}<span>{category === 'all' ? models.length : models.filter(model => model.categories.some(value => value === category)).length}</span></button>)}</div><div className="local-model-toggles"><label><input type="checkbox" checked={filters.installedOnly} onChange={event => updateFilter('installedOnly', event.target.checked)} />Installed only</label><label title={hardware?.totalMemoryBytes ? 'Compares suggested model RAM with total system RAM; this is an estimate, not a benchmark.' : 'System RAM must be detected before filtering.'}><input type="checkbox" checked={filters.fitsMemoryOnly} disabled={!hardware?.totalMemoryBytes} onChange={event => updateFilter('fitsMemoryOnly', event.target.checked)} />Fits my RAM estimate</label></div></div>
    <div className="local-model-results-heading"><span>{shown.length} {shown.length === 1 ? 'model' : 'models'}{shown.length !== models.length ? ` of ${models.length}` : ''}</span>{(filters.search || filters.category !== 'all' || filters.size !== 'all' || filters.installedOnly || filters.fitsMemoryOnly) && <button className="inline-link" onClick={() => { setFilters(initialFilters); setPageSize(12); }}>Clear filters</button>}{downloading && <span role="status">A model download is in progress. Progress appears below.</span>}</div>
    {shown.length ? <div className="local-model-grid">{shown.slice(0, pageSize).map(model => {
      const Icon = categoryIcon(model.categories);
      const installedModel = installedLocalModel(model.tag, installed);
      const chatReady = installedLocalModel(model.tag, chatAvailable);
      const download = [...downloads].reverse().find(item => item.model === model.tag);
      const fit = modelMemoryFit(model, hardware);
      const source = safeLocalModelSource(model.sourceUrl), license = safeLocalModelSource(model.licenseUrl);
      return <article className={`local-model-card${installedModel ? ' is-installed' : ''}`} key={model.id}>
        <div className="local-model-card-top"><span className="local-model-card-icon"><Icon size={20} /></span>{installedModel ? <Badge tone="green" dot>Installed</Badge> : <Badge>{model.family}</Badge>}</div><h4>{model.name}</h4><code className="local-model-tag">{model.tag}</code><p>{model.description}</p>{installedModel && !chatReady && <div className="local-model-chat-note" role="status"><strong>Chat compatibility unverified or unsupported</strong><p>These weights are installed, but this model is not available for Office text chat.</p></div>}<div className="local-model-use-tags">{model.categories.map(category => <span key={category}>{localModelCategoryLabels[category] ?? category}</span>)}</div>
        <dl className="local-model-card-facts"><div><dt>Weight download</dt><dd>≈ {localModelSize(model.downloadBytes)}</dd></div><div><dt>Suggested RAM</dt><dd>{model.recommendedRamGb ? `${model.recommendedRamGb}+ GB` : 'Not reported'}</dd></div></dl><div className={`local-model-memory is-${fit}`}>{fit === 'suggested' ? <><Check size={12} />Within your system RAM estimate</> : fit === 'limited' ? 'More RAM suggested than this computer reports' : 'Check your available RAM before downloading'}</div>
        {download?.status === 'failed' && <p className="local-model-download-error" role="status">Last download failed: {download.message}</p>}{download?.status === 'cancelled' && <p className="local-model-download-note" role="status">Download cancelled. You can start it again.</p>}
        <div className="local-model-card-actions"><button className={`button ${installedModel ? 'button-ghost' : 'button-primary'}`} disabled={busy || downloading || !ready} onClick={() => { void onDownload(model.tag); }}><Download size={14} />{download?.status === 'downloading' ? 'Downloading…' : download?.status === 'queued' ? 'Queued' : installedModel ? 'Check / update' : 'Download model'}</button><details><summary>Details<ChevronDown size={12} /></summary><div><strong>Licence: {model.license}</strong>{model.minimumOllamaVersion && <p>Requires Ollama {model.minimumOllamaVersion} or later.</p>}{model.notes && <p>{model.notes}</p>}{model.manifestDigest && <p>Catalog manifest reference: <code>{model.manifestDigest}</code></p>}<p>Download size and RAM are estimates for this model tag. A download stores weights locally; it does not verify answer quality.</p>{source && <a href={source} target="_blank" rel="noopener noreferrer">Model source<ExternalLink size={12} /></a>}{license && <a href={license} target="_blank" rel="noopener noreferrer">Licence details<ExternalLink size={12} /></a>}</div></details></div>
      </article>;
    })}</div> : <div className="local-model-empty"><Search size={24} /><h4>No models match these filters</h4><p>Try a different model family or remove a size or RAM filter.</p></div>}
    {shown.length > pageSize && <button className="button button-ghost local-model-show-more" onClick={() => setPageSize(current => current + 12)}>Show more models ({shown.length - pageSize} remaining)<ChevronDown size={14} /></button>}
    <p className="local-model-footnote">Models run locally after their weights are downloaded. Keep Ollama running. New models and packs install only when you choose them. Automatic maintenance can update the same installed library tags according to its settings. Downloads and update checks need internet access.</p>
  </section>;
}

export function LocalModelCatalog({ status, busy, onDownload, onDownloadBatch }: { status: DesktopStatus; busy: boolean; onDownload: (model: string) => Promise<void>; onDownloadBatch: (models: string[]) => Promise<void> }) {
  const [catalog, setCatalog] = useState<DesktopModelCatalogResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    void api<DesktopModelCatalogResponse>('/api/desktop/models/catalog', { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) { setCatalog(data); setLoading(false); }
    }).catch(cause => {
      if (!controller.signal.aborted) { setError(cause instanceof Error ? cause.message : 'The local catalog could not be loaded.'); setLoading(false); }
    });
    return () => controller.abort();
  }, [attempt]);
  const ollama = status.providers.find(provider => provider.provider === 'ollama');
  const installed = ollama?.installedModels ?? ollama?.models ?? [];
  const downloadPack = useCallback(async (id: string) => {
    const pack = catalog?.packs.find(candidate => candidate.id === id);
    if (!catalog || !pack) return;
    const summary = localPackSummary(pack, catalog.models, installed);
    if (summary.valid && summary.missing.length && ollama?.status === 'ready' && !busy) await onDownloadBatch(summary.missing.map(model => model.tag));
  }, [catalog, installed, ollama?.status, busy, onDownloadBatch]);
  if (!catalog) return <section className="local-model-catalog local-model-catalog-loading" aria-label="Free local model library"><h2>Free local model library</h2>{loading ? <Spinner label="Loading the built-in model catalog" /> : <><p className="inline-warning" role="status">{error}</p><p>You can retry the catalog or use an exact model tag below.</p><button className="button button-ghost" onClick={() => setAttempt(current => current + 1)}>Retry model catalog</button></>}</section>;
  return <LocalModelCatalogView models={catalog.models} packs={catalog.packs} installed={installed} chatAvailable={ollama?.models ?? []} downloads={status.downloads} {...(status.hardware ? { hardware: status.hardware } : {})} catalogDate={catalog.updatedAt} ready={ollama?.status === 'ready'} busy={busy} onDownload={onDownload} onDownloadPack={downloadPack} />;
}
