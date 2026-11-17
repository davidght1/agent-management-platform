import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopMaintenanceStatus } from '@amp/office-contracts';
import { DesktopMaintenanceView, isNewerStableEngine, maintenanceActionUrl } from './DesktopMaintenance';

const base: DesktopMaintenanceStatus = {
  settings: { autoCheck: true, autoRuntimeUpdates: true, autoModelUpdates: true, trackedModels: [] },
  engine: { supported: true, mode: 'managed', status: 'not-installed', latestVersion: '0.15.0', downloadBytes: 1_600_000_000, message: 'Choose setup to install the local engine.' },
  models: [], checking: false,
};
const render = (status: DesktopMaintenanceStatus = base, eligibleInstalledModels: string[] = [], error?: string) => renderToStaticMarkup(createElement(DesktopMaintenanceView, { maintenance: status, eligibleInstalledModels, busy: false, onAction: async () => {}, ...(error ? { error } : {}) }));

describe('explicit local engine setup and evidence', () => {
  it('shows the engine archive size and opt-in setup without starting downloads on render', () => {
    const action = vi.fn(async () => {});
    const html = renderToStaticMarkup(createElement(DesktopMaintenanceView, { maintenance: base, eligibleInstalledModels: [], busy: false, onAction: action }));
    expect(html).toContain('Install local engine · 1.6 GB');
    expect(html).toContain('Model weights are a separate download');
    expect(html).toContain('No model tags are tracked yet');
    expect(html).toContain('Library downloads you choose join tracking; automatic updates start only once weights are installed.');
    expect(html).toContain('No new model weights are downloaded just by opening this panel');
    expect(action).not.toHaveBeenCalled();
  });
  it('does not pretend an unchecked archive size or version is known', () => {
    const html = render({ ...base, engine: { supported: true, mode: 'managed', status: 'not-installed', message: 'Release metadata is unavailable.' } });
    expect(html).toContain('Install local engine · approximately 1.6 GB');
    expect(html).toContain('The exact archive size will appear after an online release check');
    expect(html).toContain('Not yet checked');
    expect(html).not.toContain('>Ready<');
  });
  it('displays real progress and verification state separately from completed installation', () => {
    const html = render({ ...base, engine: { ...base.engine, status: 'downloading', completedBytes: 400_000_000 } });
    expect(html).toContain('400 MB / 1.6 GB');
    expect(html).toContain('max="1600000000" value="400000000"');
    expect(html).toContain('Cancel engine setup');
    expect(html).not.toContain('>Ready<');
    const verifying = render({ ...base, engine: { ...base.engine, status: 'verifying' } });
    expect(verifying).toContain('Verifying the official archive before installation');
    expect(verifying).not.toContain('value="1600000000"');
  });
  it('keeps the existing external updater and model storage separate from managed setup', () => {
    const html = render({ ...base, engine: { ...base.engine, mode: 'external', status: 'ready', installedVersion: '0.14.0', message: 'External Ollama is running.' } });
    expect(html).toContain('Existing external installation');
    expect(html).toContain('Update external Ollama');
    expect(html).toContain('its own model storage');
    expect(html).toContain('Existing external weights are not moved or copied');
    expect(html).toContain('Install local engine');
    expect(html).not.toContain('>Update local engine<');
  });
  it('waits for idle work and shows offline checks without promising current versions', () => {
    const html = render({ ...base, lastCheckedAt: '2026-11-11T12:00:00Z', error: 'Offline: registry check failed.', engine: { ...base.engine, installedVersion: '0.14.0', status: 'waiting-idle', message: 'An office task is still running.' } });
    expect(html).toContain('Waiting for idle');
    expect(html).toContain('No global Ollama process is stopped');
    expect(html).toContain('Offline: registry check failed.');
    expect(html).toContain('Offline or failed checks do not establish');
    expect(html).toMatch(/datetime="2026-11-11T12:00:00Z"/i);
    expect(html).not.toContain('Always latest');
  });
  it('keeps app updates manual and unavailable managed setup honest', () => {
    const html = render({ ...base, engine: { supported: false, mode: 'external', status: 'stopped', message: 'Managed setup is not supported on this platform.' } });
    expect(html).toContain('App-managed engine setup is available on supported Windows computers');
    expect(html).toContain('External Ollama mode');
    expect(html).not.toContain('Existing external installation');
    expect(html).not.toContain('Install local engine ·');
    expect(html).toContain('Agent Office itself updates through your private GitHub installer workflow');
    expect(html).toContain('does not update the app or its bundled catalog');
  });
  it('preserves the ready old engine while showing a failed update and delayed automatic retry', () => {
    const html = render({ ...base, engine: { ...base.engine, status: 'ready', installedVersion: '0.14.0', latestVersion: '0.15.0', updateError: 'The new archive checksum did not match.', updateRetryAt: '2026-11-11T18:00:00Z', message: 'The existing engine remains available.' } });
    expect(html).toContain('Last engine update needs attention');
    expect(html).toContain('The new archive checksum did not match.');
    expect(html).toContain('Next automatic retry no earlier than');
    expect(html).toMatch(/datetime="2026-11-11T18:00:00Z"/i);
    expect(html).toContain('The installed engine 0.14.0 is still ready.');
    expect(html).toContain('An explicit engine setup or update action can retry now.');
    const update = html.match(/<button[^>]*>[\s\S]*?Update local engine<\/button>/)?.[0];
    expect(update).toBeTruthy();
    expect(update).not.toContain('disabled=""');
    expect(html).not.toContain('0.15.0 is still ready');
  });
});

describe('same-tag model maintenance and bounded choices', () => {
  it('shows a persisted model retry date and an explicit retry without claiming a failed pull is current', () => {
    const html = render({ ...base, settings: { ...base.settings, trackedModels: ['local:3b'] }, models: [{ model: 'local:3b', state: 'failed', updateRetryAt: '2026-11-17T12:15:00Z', updateError: 'The previous pull failed; installed weights were preserved.' }] });
    expect(html).toContain('Automatic model retry delayed');
    expect(html).toContain('The previous pull failed; installed weights were preserved.');
    expect(html).toMatch(/datetime="2026-11-17T12:15:00Z"/i);
    expect(html).toContain('Retry model update');
    expect(html).toContain('Use Retry model update to retry now when local work is idle.');
    expect(html).not.toContain('Matches last check');
  });
  it('renders persisted policy values and exact installed tags offered for tracking', () => {
    const html = render({ ...base, settings: { ...base.settings, autoRuntimeUpdates: false, trackedModels: ['already:3b'] } }, ['already:3b', 'eligible:7b']);
    expect(html.match(/type="checkbox"[^>]*checked=""/g)).toHaveLength(2);
    expect(html).toContain('Track installed library models');
    expect(html).toContain('eligible:7b');
    expect(html).toContain('Only these already installed tags will be tracked');
    expect(html).toContain('New model families, sizes and packs are never selected automatically');
  });
  it('shows installed/latest digests and never treats unknown or missing weights as current', () => {
    const html = render({ ...base, settings: { ...base.settings, trackedModels: ['code:3b', 'missing:7b'] }, models: [{ model: 'code:3b', state: 'available', installedDigest: 'sha256:before', latestDigest: 'sha256:after', message: 'The same tag has changed.' }, { model: 'missing:7b', state: 'not-installed', message: 'Weights were removed outside the app.' }] });
    expect(html).toContain('sha256:before');
    expect(html).toContain('sha256:after');
    expect(html).toContain('Update available');
    expect(html).toContain('Weights are not installed');
    expect(html).not.toContain('Matches last check');
  });
  it('offers the next eight updates explicitly when a larger tracked set has changed', () => {
    const tags = Array.from({ length: 12 }, (_, index) => `local-model-${index}:3b`);
    const html = render({ ...base, settings: { ...base.settings, trackedModels: tags }, models: tags.map(model => ({ model, state: 'available' })) });
    expect(html).toContain('Update next 8 models');
    expect(html).toContain('4 more available updates remain for a later batch');
    expect(html).not.toContain('Update 12 tracked models');
  });
  it('escapes update errors and model observations as text', () => {
    const html = render({ ...base, settings: { ...base.settings, trackedModels: ['local:3b'] }, models: [{ model: 'local:3b', state: 'failed', message: '<script>not executable</script>' }] }, [], '<img src=x onerror=bad()>');
    expect(html).toContain('&lt;script&gt;not executable&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=bad()&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
  });
});

describe('engine version and protocol boundaries', () => {
  it('uses semantic numeric order and does not offer a downgrade from a newer engine', () => {
    expect(isNewerStableEngine('0.9.9', '0.10.0')).toBe(true);
    expect(isNewerStableEngine('0.15.0', '0.14.9')).toBe(false);
    expect(isNewerStableEngine('v0.15.0', '0.15.0')).toBe(false);
    expect(isNewerStableEngine('0.15.0-rc.2', '0.15.0')).toBe(true);
    expect(isNewerStableEngine('0.15.0', '0.16.0-rc.1')).toBe(false);
    expect(isNewerStableEngine('unavailable', '0.16.0')).toBe(false);
    const html = render({ ...base, engine: { ...base.engine, status: 'ready', installedVersion: '0.16.0', latestVersion: '0.15.0' } });
    expect(html).not.toContain('>Update local engine<');
    expect(html).toContain('0.16.0');
  });
  it('keeps engine/model mutations on their actual API routes and preferences on maintenance', () => {
    expect(maintenanceActionUrl('runtime/install')).toBe('/api/desktop/runtime/install');
    expect(maintenanceActionUrl('runtime/start')).toBe('/api/desktop/runtime/start');
    expect(maintenanceActionUrl('runtime/cancel')).toBe('/api/desktop/runtime/cancel');
    expect(maintenanceActionUrl('models/track')).toBe('/api/desktop/models/track');
    expect(maintenanceActionUrl('models/update')).toBe('/api/desktop/models/update');
    expect(maintenanceActionUrl('settings')).toBe('/api/desktop/maintenance/settings');
    expect(maintenanceActionUrl('check')).toBe('/api/desktop/maintenance/check');
  });
});
