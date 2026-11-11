import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Connection, DesktopStatus } from '@amp/office-contracts';
import { DesktopConnections, DesktopPermissions } from './DesktopConnections';
import { connectionRuntimes } from '../desktop';

const status: DesktopStatus = {
  mode: 'desktop', platform: 'win32', version: '0.1.0', dataDirectory: 'C:\\Users\\David\\Agentic Office', downloads: [], permissions: [],
  providers: [
    { provider: 'codex', installed: true, authenticated: false, authMode: 'none', status: 'signed-out', models: [], message: 'Sign in through official Codex.' },
    { provider: 'claude-code', installed: false, authenticated: false, authMode: 'none', status: 'missing', models: [], message: 'Claude Code is not installed.' },
    { provider: 'ollama', installed: true, authenticated: true, authMode: 'local', status: 'ready', models: ['qwen3:0.6b'], message: 'One model installed.' },
  ],
};
const mutate = async () => true;
const render = (data: DesktopStatus = status, connections: Connection[] = []) => renderToStaticMarkup(createElement(DesktopConnections, { status: data, connections, mutate, busy: false, onRefresh: async () => {} }));

describe('native account and model setup', () => {
  it('uses official native sign-in without collecting passwords or API keys', () => {
    const html = render();
    expect(html).toContain('Sign in to Codex');
    expect(html).toContain('https://code.claude.com/docs/en/setup');
    expect(html).toContain('Set up Claude Code');
    expect(html).not.toContain('Sign in to Claude Code');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('Email address');
    expect(html).not.toContain('signin-with-chatgpt');
    expect(html).toContain('not automatically synchronized');
    expect(html).toContain('qwen3:0.6b');
  });
  it('does not label an in-progress download as an installed model', () => {
    const html = render({ ...status, downloads: [{ id: 'pull-a', model: 'qwen3:1.7b', status: 'downloading', completed: 10, total: 100, message: 'Pulling model weights' }] });
    expect(html).toContain('Downloading');
    expect(html).toContain('Pulling model weights');
    expect(html).toContain('value="10"');
    expect(html).not.toContain('<li>qwen3:1.7b</li>');
  });
  it('shows provider-reported identity and permits reconnecting an invalidated connection', () => {
    const codex = status.providers[0]!;
    const data = { ...status, providers: [{ ...codex, authenticated: true, authMode: 'subscription' as const, status: 'ready' as const, models: ['actual-runtime-model'], account: 'david@example.com' }] };
    const connection: Connection = { id: 'native', provider: 'openai', name: 'Codex', status: 'error', models: [], createdAt: '2026-11-11T00:00:00Z', desktopProvider: 'codex', authMode: 'subscription' };
    const html = render(data, [connection]);
    expect(html).toContain('Signed in as david@example.com');
    expect(html).toContain('actual-runtime-model');
    expect(html).toContain('Use in my offices');
    expect(html).not.toContain('Added to your connections');
  });
  it('gates Claude subscription integration on Anthropic approval despite stale ready metadata', () => {
    const claude = { provider: 'claude-code' as const, installed: true, authenticated: true, authMode: 'subscription' as const, status: 'ready' as const, models: ['STALE MODEL'], account: 'STALE ACCOUNT', requiresProviderApproval: true, message: 'Anthropic approval is required for third-party subscription integration.' };
    const connection: Connection = { id: 'legacy-claude', name: 'Legacy Claude', provider: 'anthropic', status: 'connected', models: ['STALE MODEL'], createdAt: '2026-11-11T00:00:00Z', desktopProvider: 'claude-code', authMode: 'subscription' };
    const html = render({ ...status, providers: [claude] }, [connection]);
    expect(html).toContain('Requires Anthropic approval');
    expect(html).toContain('Open official Claude Code');
    expect(html).toContain('do not become Office worker runs');
    expect(html).toContain('separate API billing');
    expect(html).not.toContain('Sign in to Claude Code');
    expect(html).not.toContain('Use in my offices');
    expect(html).not.toContain('Added to your connections');
    expect(html).not.toContain('Sign out');
    expect(html).not.toContain('STALE MODEL');
    expect(html).not.toContain('STALE ACCOUNT');
  });
  it('keeps a gated Claude provider error visible without presenting it as connected', () => {
    const html = render({ ...status, providers: [{ ...status.providers[1]!, installed: true, status: 'error', requiresProviderApproval: true, message: 'Standalone Claude Code could not open its terminal.' }] });
    expect(html).toContain('Standalone Claude Code could not open its terminal.');
    expect(html).toContain('Requires Anthropic approval');
    expect(html).not.toContain('>Ready<');
    expect(html).not.toContain('Sign in to Claude Code');
    expect(html).not.toContain('Use in my offices');
  });
});

describe('local action owner decisions', () => {
  it('shows the exact request, worker, office, command and paths with one-time decisions', () => {
    const html = renderToStaticMarkup(createElement(DesktopPermissions, { permissions: [{ id: 'permission-a', provider: 'codex', kind: 'command', title: 'Run unit checks', description: 'Verify the inventory code.', command: 'npm test -- --run', paths: ['C:\\work\\inventory'], projectId: 'office-a', projectName: 'INVENTORY', workerId: 'worker-a', workerName: 'Testing', jobId: 'job-a', createdAt: '2026-11-11T00:00:00Z' }], mutate, busy: false }));
    expect(html).toContain('INVENTORY');
    expect(html).toContain('Testing');
    expect(html).toContain('npm test -- --run');
    expect(html).toContain('C:\\work\\inventory');
    expect(html).toContain('job-a');
    expect(html).toContain('Allow once');
    expect(html).toContain('Deny');
    expect(html).not.toContain('Allow all');
  });
  it('does not invent a permission request when nothing is pending', () => {
    expect(renderToStaticMarkup(createElement(DesktopPermissions, { permissions: [], mutate, busy: false }))).toBe('');
  });
});

describe('connection execution isolation', () => {
  const base: Connection = { id: 'connection-a', name: 'Provider', provider: 'openai', status: 'connected', models: [], createdAt: '2026-11-11T00:00:00Z' };
  it('offers only the native runtime for a subscription connection', () => {
    expect(connectionRuntimes({ ...base, desktopProvider: 'codex', authMode: 'subscription' })).toEqual(['desktop-codex']);
    expect(connectionRuntimes({ ...base, provider: 'anthropic', desktopProvider: 'claude-code', authMode: 'subscription' })).toEqual(['desktop-claude']);
    expect(connectionRuntimes({ ...base, provider: 'ollama', desktopProvider: 'ollama', authMode: 'local' })).toEqual(['ollama']);
  });
  it('does not offer native subscription runtimes for API credentials', () => {
    expect(connectionRuntimes({ ...base, authMode: 'api-key' })).toEqual(['chat', 'codex']);
    expect(connectionRuntimes({ ...base, provider: 'anthropic', authMode: 'api-key' })).toEqual(['chat', 'claude-managed']);
    expect(connectionRuntimes({ ...base, provider: 'gemini' })).toEqual(['chat']);
  });
});
