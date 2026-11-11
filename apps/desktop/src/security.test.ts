import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { externalWebsiteUrl, macosSignInCommand, nativeSignInEnvironment, officialAuthenticationUrl, posixSignInCommand, posixSignInInvocation, powershellSignInCommand, validateAuthTerminalRequest } from './security.js';

describe('native desktop browser and terminal boundaries', () => {
  it('opens only recognized HTTPS provider authentication addresses', () => {
    expect(officialAuthenticationUrl('https://auth.openai.com/authorize?state=example')).toBe('https://auth.openai.com/authorize?state=example');
    expect(officialAuthenticationUrl('https://claude.ai/oauth/authorize')).toBe('https://claude.ai/oauth/authorize');
    for (const value of ['http://auth.openai.com/login', 'https://auth.openai.com.evil.test/login', 'https://user:pass@auth.openai.com/login', 'file:///tmp/login', 'javascript:alert(1)']) expect(officialAuthenticationUrl(value)).toBeNull();
  });

  it('never sends file, command or loopback links to the OS browser', () => {
    expect(externalWebsiteUrl('https://example.com/result')).toBe('https://example.com/result');
    for (const value of ['file:///etc/passwd', 'javascript:alert(1)', 'https://localhost/result', 'https://127.0.0.1/result', 'https://[::1]/result', 'https://[::ffff:127.0.0.1]/result', 'https://user:pass@example.com']) expect(externalWebsiteUrl(value)).toBeNull();
  });

  it('allows only the unmodified native Claude CLI and its fixed sign-in action', () => {
    const command = join(process.cwd(), 'tools', process.platform === 'win32' ? 'claude.exe' : 'claude');
    expect(() => validateAuthTerminalRequest({ command, args: [] }, process.execPath)).not.toThrow();
    expect(() => validateAuthTerminalRequest({ command, args: ['auth', 'login'] }, process.execPath)).not.toThrow();
    for (const args of [['-p', 'run anything'], ['Office task'], ['--resume'], ['--dangerously-skip-permissions'], ['auth', 'login', '--extra'], ['auth', 'logout']]) expect(() => validateAuthTerminalRequest({ command, args }, process.execPath)).toThrow('Only the official');
    expect(() => validateAuthTerminalRequest({ command: '/bin/sh', args: ['auth', 'login'] }, process.execPath)).toThrow('could not be verified');
    expect(() => validateAuthTerminalRequest({ command: '/bin/sh', args: [] }, process.execPath)).toThrow('could not be verified');
    expect(() => validateAuthTerminalRequest({ command: 'claude', args: ['auth', 'login'] }, process.execPath)).toThrow('Invalid');
    expect(powershellSignInCommand({ command: "C:\\O'Brien\\claude.exe", args: ['auth', 'login'] })).toBe("& 'C:\\O''Brien\\claude.exe' 'auth' 'login'");
  });

  it('permits only an official Node CLI bootstrap with no task arguments or the fixed sign-in action', () => {
    const script = join(process.cwd(), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    for (const args of [[script], [script, 'auth', 'login']]) expect(() => validateAuthTerminalRequest({ command: process.execPath, args }, process.execPath)).not.toThrow();
    for (const args of [[], ['-e', 'anything'], [script, '-p', 'Office task'], [script, '--resume'], [script, 'auth', 'login', '--extra'], [join(process.cwd(), 'untrusted', 'cli.js')]]) expect(() => validateAuthTerminalRequest({ command: process.execPath, args }, process.execPath)).toThrow();
  });

  it('preserves only the sanitized runtime environment for native sign-in', () => {
    const env = { PATH: '/trusted/tools', HOME: '/local/user', AMP_TEST_ENV: 'retained' };
    const request = { command: '/trusted/claude', args: ['auth', 'login'], env };
    expect(nativeSignInEnvironment(request, process.execPath)).toEqual(env);
    expect(nativeSignInEnvironment({ ...request, command: process.execPath }, process.execPath)).toEqual({ ...env, ELECTRON_RUN_AS_NODE: '1' });
    expect(nativeSignInEnvironment({ command: '/trusted/claude', args: ['auth', 'login'] }, process.execPath)).toEqual({});
    expect(env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
  });

  it('limits POSIX terminal argv to required environment and credential-free proxy settings', () => {
    const invocation = posixSignInInvocation({ command: '/trusted/claude', args: ['auth', 'login'], env: {
      HOME: '/local/user', LC_ALL: 'he_IL.UTF-8', HTTPS_PROXY: 'https://proxy.example:8443',
      HTTP_PROXY: 'http://user:secret@proxy.example', ALL_PROXY: 'https://proxy.example/?token=secret',
      OPENAI_API_KEY: 'provider-secret', ANTHROPIC_BASE_URL: 'https://paid.example',
      NODE_OPTIONS: '--require /unsafe.js', OTHER_SERVICE_TOKEN: 'unrelated-secret',
      SSL_CERT_FILE: '/safe/corporate-ca.pem', TERM: 'bad\nvalue',
    } });
    expect(invocation.command).toBe('/usr/bin/env');
    expect(invocation.args).toContain('-i');
    expect(invocation.args).toContain('HOME=/local/user');
    expect(invocation.args).toContain('LC_ALL=he_IL.UTF-8');
    expect(invocation.args).toContain('HTTPS_PROXY=https://proxy.example:8443');
    expect(invocation.args).toContain('SSL_CERT_FILE=/safe/corporate-ca.pem');
    expect(invocation.args).toContain('TERM=xterm-256color');
    expect(invocation.args.join('\n')).not.toMatch(/secret|paid\.example|unsafe\.js|bad\nvalue|ELECTRON_RUN_AS_NODE/);
    expect(invocation.args.slice(-3)).toEqual(['/trusted/claude', 'auth', 'login']);
  });

  it.skipIf(process.platform === 'win32')('removes terminal-server credentials and preserves shell-quoted paths and arguments', () => {
    const base = mkdtempSync(join(tmpdir(), 'amp-auth-terminal-'));
    const directory = join(base, "O'Brien \" $() `literal`");
    mkdirSync(directory);
    try {
      const payload = "literal ' \" \\ `printf changed` $(printf changed)";
      const request = {
        command: process.execPath,
        args: ['-e', 'process.stdout.write(JSON.stringify({env:process.env,args:process.argv.slice(1),cwd:process.cwd()}))', '--', payload],
        cwd: directory,
        env: { HOME: directory, LANG: 'C.UTF-8', HTTPS_PROXY: 'https://proxy.example:8443' },
      };
      const output = spawnSync('/bin/sh', ['-c', posixSignInCommand(request)], { encoding: 'utf8', env: {
        ...process.env, OPENAI_API_KEY: 'stale-key', ANTHROPIC_AUTH_TOKEN: 'stale-token',
        NODE_OPTIONS: '--require /stale-terminal-injection.js', OTHER_SERVICE_TOKEN: 'stale-unrelated-token',
      } });
      expect(output.error).toBeUndefined();
      expect(output.status, output.stderr).toBe(0);
      const result = JSON.parse(output.stdout) as { env: NodeJS.ProcessEnv; args: string[]; cwd: string };
      expect(result.env.HOME).toBe(directory);
      expect(result.env.HTTPS_PROXY).toBe('https://proxy.example:8443');
      expect(result.env.ELECTRON_RUN_AS_NODE).toBe('1');
      for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'NODE_OPTIONS', 'OTHER_SERVICE_TOKEN']) expect(result.env).not.toHaveProperty(key);
      expect(result.args).toEqual([payload]);
      expect(result.cwd).toBe(directory);
      const appleScript = macosSignInCommand(request);
      const prefix = 'tell application "Terminal" to do script ';
      expect(appleScript.startsWith(prefix)).toBe(true);
      expect(JSON.parse(appleScript.slice(prefix.length))).toBe(posixSignInCommand(request));
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});
