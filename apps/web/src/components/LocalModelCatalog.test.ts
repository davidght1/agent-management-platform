import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DesktopModelDownload } from '@amp/office-contracts';
import { filterLocalModels, type LocalModelOption, type LocalModelPackOption } from '../local-models';
import { LocalModelCatalogView, type LocalModelCatalogViewProps } from './LocalModelCatalog';

const gb = 1_000_000_000;
const gib = 1024 ** 3;
const model: LocalModelOption = {
  id: 'compact-code', tag: 'example-code:3b', name: 'Compact Code', family: 'Example',
  description: 'Code review and explanations.', categories: ['coding', 'multilingual'], downloadBytes: 1.9 * gb,
  recommendedRamGb: 8, license: 'Apache 2.0', licenseUrl: 'https://example.com/license', sourceUrl: 'https://example.com/model', textOnly: true,
};
const balanced: LocalModelOption = { ...model, id: 'balanced-chat', tag: 'example-chat:8b', name: 'Balanced Chat', categories: ['general'], downloadBytes: 5 * gb, recommendedRamGb: 16 };
const pack: LocalModelPackOption = { id: 'balanced', name: 'Balanced', description: 'Coding and everyday chat.', modelIds: [model.id, balanced.id] };
const base: LocalModelCatalogViewProps = { models: [model], packs: [], installed: [], chatAvailable: [], downloads: [], ready: true, busy: false, onDownload: async () => {}, onDownloadPack: async () => {} };
const render = (overrides: Partial<LocalModelCatalogViewProps> = {}) => renderToStaticMarkup(createElement(LocalModelCatalogView, { ...base, ...overrides }));
const cards = (html: string) => html.match(/<article class="local-model-card[^"\n]*"[\s\S]*?<\/article>/g) ?? [];
const button = (html: string, label: string) => (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []).find(markup => markup.includes(label));
const download = (status: DesktopModelDownload['status']): DesktopModelDownload => ({ id: 'download-a', model: model.tag, status, completed: 50, total: 100, message: 'Recorded download status' });

describe('local model availability and transfer evidence', () => {
  it('labels only the exact installed model tag as installed', () => {
    const exact = cards(render({ installed: ['example-code:3b'], chatAvailable: ['example-code:3b'] }))[0]!;
    expect(exact).toContain('is-installed');
    expect(exact).toContain('>Installed</span>');
    expect(exact).toContain('Check / update');
    const otherVariant = cards(render({ installed: ['example-code:8b'] }))[0]!;
    expect(otherVariant).not.toContain('is-installed');
    expect(otherVariant).not.toContain('>Installed</span>');
    expect(otherVariant).toContain('Download model');
  });

  it('distinguishes installed weights from verified Office text-chat availability', () => {
    const card = cards(render({ installed: [model.tag], chatAvailable: [] }))[0]!;
    expect(card).toContain('is-installed');
    expect(card).toContain('>Installed</span>');
    expect(card).toContain('Chat compatibility unverified or unsupported');
    expect(card).toContain('These weights are installed, but this model is not available for Office text chat.');
    expect(button(card, 'Check / update')).not.toContain('disabled=""');
    const compatible = cards(render({ installed: [model.tag], chatAvailable: [model.tag] }))[0]!;
    expect(compatible).not.toContain('Chat compatibility unverified or unsupported');
    expect(compatible).not.toContain('not available for Office text chat');
  });

  it('retains physically installed weights in the installed-only selection even when chat is unsupported', () => {
    const physicallyInstalled = [model.tag];
    const filtered = filterLocalModels([model, balanced], { search: '', category: 'all', size: 'all', installedOnly: true, fitsMemoryOnly: false, sort: 'recommended' }, physicallyInstalled);
    const html = render({ models: filtered, installed: physicallyInstalled, chatAvailable: [] });
    expect(cards(html)).toHaveLength(1);
    expect(html).toContain('Compact Code');
    expect(html).not.toContain('Balanced Chat');
    expect(html).toContain('Chat compatibility unverified or unsupported');
  });

  it.each(['downloading', 'failed', 'completed'] as const)('does not promote a %s transfer record to an installed model', status => {
    const card = cards(render({ downloads: [download(status)] }))[0]!;
    expect(card).not.toContain('is-installed');
    expect(card).not.toContain('>Installed</span>');
    if (status === 'downloading') {
      expect(card).toContain('Downloading…');
      expect(button(card, 'Downloading…')).toContain('disabled=""');
    }
    if (status === 'failed') {
      expect(card).toContain('Last download failed: Recorded download status');
      expect(button(card, 'Download model')).not.toContain('disabled=""');
    }
  });

  it('keeps an installed model installed after an update failure and exposes the failure', () => {
    const card = cards(render({ installed: [model.tag], chatAvailable: [model.tag], downloads: [{ ...download('failed'), message: 'Update interrupted' }] }))[0]!;
    expect(card).toContain('>Installed</span>');
    expect(card).toContain('Last download failed: Update interrupted');
    expect(card).toContain('Check / update');
  });

  it('shows a queued download as pending rather than installed', () => {
    const card = cards(render({ downloads: [download('queued')] }))[0]!;
    expect(card).toContain('Queued');
    expect(card).not.toContain('is-installed');
    expect(card).not.toContain('>Installed</span>');
    expect(button(card, 'Queued')).toContain('disabled=""');
  });

  it('lets a cancelled download be restarted without inventing installed weights', () => {
    const card = cards(render({ downloads: [download('cancelled')] }))[0]!;
    expect(card).toContain('Download cancelled');
    expect(card).not.toContain('is-installed');
    expect(card).not.toContain('>Installed</span>');
    expect(button(card, 'Download model')).not.toContain('disabled=""');
  });
});

describe('honest hardware and local capability guidance', () => {
  it('treats unknown hardware as unknown while leaving an explicit download available', () => {
    const html = render();
    expect(html).toContain('Hardware information unavailable');
    expect(html).toContain('Check your available RAM before downloading');
    expect(html).not.toContain('Within your system RAM estimate');
    expect(html).not.toContain('Suggested for your RAM');
    expect(button(html, 'Download model')).not.toContain('disabled=""');
  });

  it('shows limited RAM as an advisory rather than preventing a user-selected download', () => {
    const html = render({ models: [balanced], hardware: { totalMemoryBytes: 8 * gib, cpuCount: 8 } });
    expect(html).toContain('8 GB system RAM');
    expect(html).toContain('8 CPU threads');
    expect(html).toContain('More RAM suggested than this computer reports');
    expect(button(html, 'Download model')).not.toContain('disabled=""');
    expect(html).toContain('Larger context and parallel workers need more memory');
  });

  it('explains offline persistence, no paid account requirement and the text-only adapter', () => {
    const html = render({ models: [{ ...model, categories: ['general'], textOnly: true }] });
    expect(html).toContain('No account, API key or paid plan required');
    expect(html).toContain('Model weights stay installed on this computer');
    expect(html).toContain('Download once and chat offline');
    expect(html).toContain('Choose new models · tracked tags can update automatically');
    expect(html).toContain('This Office connection supports text conversations.');
    expect(html).toContain('Image input, embeddings and local tool execution are not provided by this adapter.');
    expect(html).not.toContain('Vision family');
    expect(html).not.toContain('type="password"');
  });

  it('disables downloads when Ollama is unavailable without hiding the catalog', () => {
    const html = render({ ready: false });
    expect(html).toContain('Set up or start the local engine');
    expect(html).toContain('Compact Code');
    expect(button(html, 'Download model')).toContain('disabled=""');
  });
});

describe('explicit model pack choices', () => {
  it('shows only the missing download size and identifies already installed pack members', () => {
    const html = render({ models: [model, balanced], packs: [pack], installed: [model.tag], hardware: { totalMemoryBytes: 16 * gib } });
    expect(html).toContain('≈ 5.0 GB download');
    expect(html).toContain('16+ GB RAM suggested');
    expect(html).toContain('Suggested for your RAM');
    expect(button(html, 'Download balanced')).not.toContain('disabled=""');
    expect(html).not.toContain('≈ 6.9 GB download');
  });

  it('does not download an already installed or incomplete pack definition', () => {
    const installed = render({ models: [model, balanced], packs: [pack], installed: [model.tag, balanced.tag] });
    expect(installed).toContain('Models installed');
    expect(button(installed, 'Pack installed')).toContain('disabled=""');
    const incomplete = render({ packs: [pack] });
    expect(button(incomplete, 'Download balanced')).toContain('disabled=""');
  });

  it('skips physically installed pack weights even when none are available for Office chat', () => {
    const partial = render({ models: [model, balanced], packs: [pack], installed: [model.tag], chatAvailable: [] });
    expect(partial).toContain('≈ 5.0 GB download');
    expect(partial).not.toContain('≈ 6.9 GB download');
    const complete = render({ models: [model, balanced], packs: [pack], installed: [model.tag, balanced.tag], chatAvailable: [] });
    expect(complete).toContain('Models installed');
    expect(button(complete, 'Pack installed')).toContain('disabled=""');
    expect(complete).toContain('Chat compatibility unverified or unsupported');
  });
});

describe('model provenance details', () => {
  it('shows a model-specific Ollama minimum version without implying the software was updated', () => {
    const html = render({ models: [{ ...model, minimumOllamaVersion: '0.13.0' }] });
    expect(html).toContain('Requires Ollama 0.13.0 or later');
    expect(html).not.toContain('Ollama updated');
  });

  it('renders safe source and licence links and escapes descriptions/notes', () => {
    const html = render({ models: [{ ...model, description: '<script>unsafe()</script>', notes: '<img src=x onerror=unsafe()>' }] });
    expect(html).toContain('href="https://example.com/model"');
    expect(html).toContain('href="https://example.com/license"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('Licence: Apache 2.0');
    expect(html).toContain('&lt;script&gt;unsafe()&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=unsafe()&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
  });

  it('omits unsafe source/licence links while keeping the model facts visible', () => {
    const html = render({ models: [{ ...model, sourceUrl: 'javascript:unsafe()', licenseUrl: 'https://user:secret@example.com/license' }] });
    expect(html).toContain('Compact Code');
    expect(html).toContain('Licence: Apache 2.0');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="https://user:secret');
    expect(html).not.toContain('>Model source<');
    expect(html).not.toContain('>Licence details<');
  });
});
