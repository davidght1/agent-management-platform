import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { loadDesktopConfiguration, type DesktopSecretStorage } from './config.js';
import { openDesktopDatabase } from './database.js';
import { createDesktopOffice } from './office.js';
import { createDesktopRuntimes } from './runtimes.js';
import { createManagedOllama } from './managed-ollama.js';
import { createDesktopMaintenance } from './maintenance.js';
import { installDesktopNavigationPolicy } from './preview-navigation.js';
import { closeGuardedWindow, createExitController, previewExitCheckScript, waitForNativeWindowClose, type PreviewExitSnapshot } from './exit-controller.js';
import { createDesktopHttpServer, type DesktopHttpServer } from './server.js';
import { macosSignInCommand, nativeSignInEnvironment, officialAuthenticationUrl, posixSignInCommand, powershellSignInCommand, validateAuthTerminalRequest, type NativeAuthTerminalRequest } from './security.js';
import { runBrowserCheck } from './browser-check.js';
import { createPortableBackup, restorePortableBackup, PortableBackupError } from './portable-backup.js';

app.setName('Agent Office');
app.setAppUserModelId('com.agentoffice.desktop');
if (process.env.AMP_DESKTOP_DATA_DIR) app.setPath('userData', resolve(process.env.AMP_DESKTOP_DATA_DIR));

let window: BrowserWindow | null = null;
let server: DesktopHttpServer | undefined;
let database: ReturnType<typeof openDesktopDatabase> | undefined;
let office: ReturnType<typeof createDesktopOffice> | undefined;
let runtimes: ReturnType<typeof createDesktopRuntimes> | undefined;
let ollamaEngine: ReturnType<typeof createManagedOllama> | undefined;
let maintenance: ReturnType<typeof createDesktopMaintenance> | undefined;
let stopped = false, stopping = false;
let allowNextWindowClose: BrowserWindow | null = null;
let closeWindow: () => Promise<boolean> = async () => !window;

async function openOfficialSignIn(value: string) {
  const url = officialAuthenticationUrl(value);
  if (!url) throw new Error('The provider did not return a recognized official sign-in address.');
  await shell.openExternal(url);
}

function commandOnPath(name: string): string | undefined {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    const filename = join(directory, name);
    if (directory && existsSync(filename)) return filename;
  }
  return undefined;
}

async function openNativeToolTerminal(request: NativeAuthTerminalRequest) {
  validateAuthTerminalRequest(request, process.execPath);
  const environment = nativeSignInEnvironment(request, process.execPath);
  let command: string, args: string[];
  if (process.platform === 'win32') {
    command = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    args = ['-NoLogo', '-NoProfile', '-NoExit', '-EncodedCommand', Buffer.from(powershellSignInCommand(request), 'utf16le').toString('base64')];
  } else if (process.platform === 'darwin') {
    command = '/usr/bin/osascript';
    args = ['-e', 'tell application "Terminal" to activate', '-e', macosSignInCommand(request, process.execPath)];
  } else {
    const candidates = [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xterm', '-e']];
    const available = candidates.map(([name, flag]) => ({ command: commandOnPath(name!), flag: flag! })).find(candidate => candidate.command);
    if (!available?.command) throw new Error('No visible terminal is installed. Open Claude Code in your own terminal.');
    // A terminal server can ignore spawn.cwd. The quoted fixed command enters
    // the standalone folder itself before starting the unmodified native CLI.
    command = available.command; args = [available.flag, '/bin/sh', '-c', posixSignInCommand(request, process.execPath)];
  }
  await new Promise<void>((done, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false, env: environment, ...(request.cwd ? { cwd: request.cwd } : {}) });
    child.once('error', reject); child.once('spawn', () => { child.unref(); done(); });
  });
}

function activeRunCount() {
  try { return Number(database?.sqlite.prepare("SELECT count(*) AS count FROM runs WHERE status IN ('starting','running')").get()?.count ?? 0); }
  catch { return 0; }
}

async function confirmExit(): Promise<boolean> {
  const options = { type: 'question' as const, buttons: ['Keep working', 'Quit and stop tasks'], defaultId: 0, cancelId: 0, title: 'Tasks are still running', message: 'Leaving the desktop application stops its local tasks.', detail: 'Keep this window open to let the current local work continue.' };
  const answer = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  return answer.response === 1;
}

async function shutdown() {
  if (stopped || stopping) return;
  stopping = true;
  try { await maintenance?.dispose(); } catch { /* Maintenance cannot block workspace shutdown. */ }
  try { await server?.close(); } catch { /* Stop incoming requests before database shutdown. */ }
  try { if (office) await office.dispose(); else await runtimes?.dispose(); } catch { /* Exit continues; interrupted jobs are reconciled on restart. */ }
  try { await ollamaEngine?.dispose(); } catch { /* Only the app-owned local engine is stopped. */ }
  try { database?.close(); } catch { /* A failed close must not loop app.quit. */ }
  stopped = true; stopping = false;
}

const exitController = createExitController({ activeRunCount, confirmExit, closeWindow: () => closeWindow(), shutdown, quit: () => app.quit() });

async function createWindow() {
  const dataDirectory = app.getPath('userData');
  let secretStorage: DesktopSecretStorage | undefined;
  const insecureBackend = process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text';
  if (safeStorage.isEncryptionAvailable() && !insecureBackend) secretStorage = {
    encryptString: value => safeStorage.encryptString(value),
    decryptString: value => safeStorage.decryptString(Buffer.from(value)),
  };
  const config = loadDesktopConfiguration(dataDirectory, secretStorage);
  const applicationPath = app.getAppPath();
  const webDirectory = app.isPackaged ? join(process.resourcesPath, 'web') : resolve(applicationPath, '../web/dist');
  const migrationsDirectory = app.isPackaged ? join(process.resourcesPath, 'drizzle') : resolve(applicationPath, '../office-api/drizzle');
  database = openDesktopDatabase(join(dataDirectory, 'office.sqlite'), migrationsDirectory);
  const isIdle = () => !office?.hasActiveDataTransfer() && activeRunCount() === 0 && !runtimes?.hasActiveWork() && !(runtimes?.downloads() ?? []).some(download => download.status === 'queued' || download.status === 'downloading');
  ollamaEngine = createManagedOllama({ directory: join(dataDirectory, 'ollama-engine'), platform: process.platform, arch: process.arch, isIdle });
  const ollamaBaseUrl = () => {
    if (ollamaEngine?.status().mode !== 'managed') return 'http://127.0.0.1:11434';
    const endpoint = ollamaEngine.baseUrl();
    if (!endpoint) throw new Error('The managed Ollama engine is not ready. Start it in AI Integration.');
    return endpoint;
  };
  runtimes = createDesktopRuntimes({
    stateDirectory: join(dataDirectory, 'runtime'), openExternal: openOfficialSignIn, openTerminal: openNativeToolTerminal,
    getOllamaBaseUrl: ollamaBaseUrl,
    browserCheck: runBrowserCheck,
    beforeOllamaStart: () => { if (maintenance?.applying()) throw new Error('Local model maintenance is applying an update. Wait for it to finish before starting another local task.'); },
    beforeOllamaDownload: () => { if (ollamaEngine?.applying()) throw new Error('The local Ollama engine is restarting. Wait for it to become ready before downloading model weights.'); },
  });
  maintenance = createDesktopMaintenance({ directory: join(dataDirectory, 'maintenance'), runtimes, engine: ollamaEngine, isIdle, ollamaBaseUrl });
  const sourceDatabase = database;
  office = createDesktopOffice({ database, encryptionKey: config.encryptionKey, userId: config.userId, userName: 'Local workspace', dataDirectory, version: app.getVersion(), platform: process.platform, runtimes, maintenance,
    portableBackup: {
      async export(passphrase) {
        const choice = await dialog.showSaveDialog({ title: 'Save encrypted workspace backup', defaultPath: join(app.getPath('documents'), `Agent-Office-${new Date().toISOString().slice(0, 10)}.aobackup`), filters: [{ name: 'Encrypted Agent Office backup', extensions: ['aobackup'] }] });
        if (choice.canceled || !choice.filePath) return { cancelled: true };
        try {
          await createPortableBackup({ database: sourceDatabase.sqlite, dataDirectory, userId: config.userId, passphrase, archivePath: choice.filePath, appVersion: app.getVersion() });
          return { path: choice.filePath };
        } catch (error) { throw new Error(error instanceof PortableBackupError ? error.message : 'The encrypted backup could not be saved. Choose a new writable file and try again.'); }
      },
      async restore(passphrase) {
        const archive = await dialog.showOpenDialog({ title: 'Choose encrypted Agent Office backup', properties: ['openFile'], filters: [{ name: 'Encrypted Agent Office backup', extensions: ['aobackup'] }] });
        if (archive.canceled || !archive.filePaths[0]) return { cancelled: true };
        const parent = await dialog.showOpenDialog({ title: 'Choose a parent folder for a new restored workspace', properties: ['openDirectory', 'createDirectory'] });
        if (parent.canceled || !parent.filePaths[0]) return { cancelled: true };
        const destinationDirectory = join(parent.filePaths[0], `Agent-Office-Restored-${Date.now()}-${randomUUID().slice(0, 8)}`);
        try { await restorePortableBackup({ archivePath: archive.filePaths[0], destinationDirectory, migrationsDirectory, passphrase, ...(secretStorage ? { secretStorage } : {}) }); }
        catch (error) { throw new Error(error instanceof PortableBackupError ? error.message : 'The backup could not be restored. The current workspace was preserved.'); }
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, app.isPackaged ? [] : [applicationPath], { detached: true, stdio: 'ignore', env: { ...process.env, AMP_DESKTOP_DATA_DIR: destinationDirectory } });
          child.once('error', () => reject(new Error('The backup was restored, but its window could not open. Use the restored folder as your desktop workspace.')));
          child.once('spawn', () => { child.unref(); done(); });
        });
        return { path: destinationDirectory };
      },
    },
  });
  server = await createDesktopHttpServer({ webDirectory, office, identity: { id: config.userId, name: 'Local workspace' } });
  window = new BrowserWindow({
    title: 'Agent Office', width: 1500, height: 950, minWidth: 900, minHeight: 650, backgroundColor: '#f8fafc', show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, partition: 'persist:agent-office' },
  });
  window.removeMenu();
  const localOrigin = server.origin;
  const contents = window.webContents;
  // Prevent direct non-proxied UDP address exposure from saved preview frames.
  // This is a transport/privacy restriction, not a complete network sandbox.
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
  contents.on('will-attach-webview', event => event.preventDefault());
  const navigation = installDesktopNavigationPolicy(contents, localOrigin, url => shell.openExternal(url));
  closeWindow = async () => {
    const target = window;
    if (!target || target.isDestroyed()) return true;
    return closeGuardedWindow({
      inspect: async approved => {
        if (window !== target || target.isDestroyed() || !navigation.isTrustedMain(contents.mainFrame)) return null;
        return await contents.executeJavaScript(previewExitCheckScript(localOrigin, approved)) as PreviewExitSnapshot | null;
      },
      confirmDiscard: async () => {
        const answer = await dialog.showMessageBox(target, {
          type: 'warning', buttons: ['Keep working', 'Discard unsaved input and quit'], defaultId: 0, cancelId: 0,
          title: 'Preview input is not confirmed saved', message: 'This preview has unsaved input or a recovery copy.',
          detail: 'Keep working to save or export it. Quitting discards the current unconfirmed input and any recovery copy.',
        });
        return answer.response === 1;
      },
      // The UI consumes its permit only for the approved snapshot. Unknown or
      // newer beforeunload vetoes are honored with the backend fully available.
      close: () => waitForNativeWindowClose(target,
        () => { allowNextWindowClose = target; },
        () => { if (allowNextWindowClose === target) allowNextWindowClose = null; }),
    });
  };
  contents.session.on('will-download', (_event, item, source) => {
    if (source !== contents) return;
    const filename = Array.from(item.getFilename()).map(character => character.charCodeAt(0) < 32 || ['\\', '/'].includes(character) ? '-' : character).join('').slice(0, 160) || 'result';
    item.setSaveDialogOptions({ title: 'Save result', defaultPath: join(app.getPath('downloads'), filename) });
  });
  await contents.session.cookies.set({ url: server.origin, name: server.cookieName, value: server.sessionToken, path: '/', httpOnly: true, secure: false, sameSite: 'strict' });
  window.on('ready-to-show', () => window?.show());
  window.on('close', event => {
    if (stopped) return;
    if (allowNextWindowClose === window) { allowNextWindowClose = null; return; }
    event.preventDefault();
    void exitController.request();
  });
  window.on('closed', () => { window = null; });
  await window.loadURL(server.url);
  // Starting an already verified engine needs no internet. Initial installation
  // remains an explicit UI action; checks never download a first runtime/model.
  void ollamaEngine.initialize().catch(() => {}).finally(() => { if (!stopping && !stopped) maintenance?.start(); });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.show(); window?.focus(); });
  app.on('before-quit', event => {
    if (stopped) return;
    event.preventDefault();
    void exitController.request();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(createWindow).catch(async () => {
    dialog.showErrorBox('Agent Office could not start', 'The local workspace could not be opened. Existing data and credentials have not been replaced. Check that the application files are complete and the operating system can access its data directory.');
    await shutdown(); app.quit();
  });
}
