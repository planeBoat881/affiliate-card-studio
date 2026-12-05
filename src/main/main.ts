import { app, BrowserWindow, clipboard, dialog, nativeImage, protocol, session, shell, ipcMain } from 'electron';
import { mkdirSync } from 'node:fs';
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Repository } from '../core/repository.js';
import { Studio } from '../core/studio.js';
import { assertHash } from '../core/validation.js';
import { cropRect } from '../shared/model.js';
import type { Crop } from '../shared/model.js';

const runtime = resolve(process.env.ACS_DATA_DIR || join(homedir(), 'AffiliateCardStudio'));
for (const dir of ['tmp', 'chromium', 'session', 'logs', 'crashes']) mkdirSync(join(runtime, dir), { recursive: true });
process.env.TEMP = join(runtime, 'tmp');
process.env.TMP = process.env.TEMP;
app.setName('Affiliate Card Studio');
app.setPath('userData', join(runtime, 'chromium'));
app.setPath('sessionData', join(runtime, 'session'));
app.setPath('crashDumps', join(runtime, 'crashes'));
app.setAppLogsPath(join(runtime, 'logs'));
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const repository = new Repository(runtime);
const studio = new Studio(repository, {
  async render(bytes: Buffer, crop: Crop) {
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw new Error('画像を読み込めません。');
    const size = image.getSize();
    return image.crop(cropRect(size.width, size.height, crop)).resize({ width: 1200, height: 630, quality: 'best' }).toJPEG(90);
  },
});
let window: BrowserWindow | null = null;
const mainDir = dirname(fileURLToPath(import.meta.url));
const rendererDir = resolve(mainDir, '../renderer');

function trusted(event: Electron.IpcMainInvokeEvent) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !event.senderFrame.url.startsWith('app://studio/')) {
    throw new Error('許可されていない画面からの操作です。');
  }
}
function handle(name: string, action: (...args: unknown[]) => unknown) {
  ipcMain.handle(name, (event, ...args: unknown[]) => { trusted(event); return action(...args); });
}
async function start() {
  await repository.initialize();
  protocol.handle('app', async request => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'studio' || request.method !== 'GET') return new Response('Forbidden', { status: 403 });
      const path = resolve(rendererDir, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
      if (!path.startsWith(rendererDir + sep)) return new Response('Forbidden', { status: 403 });
      const bytes = await readFile(path);
      const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
      const headers = new Headers({ 'Content-Type': mime[extname(path)] || 'application/octet-stream' });
      headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'");
      return new Response(new Uint8Array(bytes), { status: 200, headers });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Response('Not found', { status: 404 });
      await appendFile(join(runtime, 'logs', 'resource-errors.txt'), new Date().toISOString() + ' ' + String(error) + '\n');
      return new Response('Resource load failed', { status: 500 });
    }
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith('app://studio/') && !details.url.startsWith('data:') && !details.url.startsWith('blob:app://studio/') }));
  handle('studio:state', () => studio.state());
  handle('studio:save', input => studio.saveDraft(input));
  handle('studio:duplicate', id => studio.duplicateDraft(String(id)));
  handle('studio:delete', id => studio.deleteDraft(String(id)));
  handle('studio:stop', code => studio.stopVersion(String(code)));
  handle('studio:origin', origin => studio.setOrigin(String(origin)));
  handle('studio:export', ids => studio.exportSite(ids as string[]));
  handle('studio:bootstrap', () => studio.exportBootstrap());
  handle('studio:image', async (hash, kind) => {
    assertHash(hash);
    if (kind !== 'source' && kind !== 'rendered') throw new Error('画像の種類が不正です。');
    const bytes = await repository.loadImage(hash, kind);
    return 'data:image/' + (kind === 'source' ? 'png' : 'jpeg') + ';base64,' + bytes.toString('base64');
  });
  handle('studio:import', async () => {
    if (!window) throw new Error('画面が閉じられています。');
    const result = await dialog.showOpenDialog(window, { title: 'カード画像を選択', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const path = result.filePaths[0];
    if ((await stat(path)).size > 20 * 1024 * 1024) throw new Error('画像は20MiB以下にしてください。');
    const image = nativeImage.createFromBuffer(await readFile(path));
    const { width, height } = image.getSize();
    if (image.isEmpty() || !width || !height || width * height > 40_000_000) throw new Error('画像を読み込めません。4,000万画素以下の画像にしてください。');
    const bytes = image.toPNG();
    const sourceHash = await repository.addSource(bytes);
    return { sourceHash, dataUrl: 'data:image/png;base64,' + bytes.toString('base64'), width, height };
  });
  handle('studio:copy', text => {
    if (typeof text !== 'string' || text.length > 10000) throw new Error('コピーする内容が不正です。');
    clipboard.writeText(text);
  });
  handle('studio:folder', async kind => {
    if (kind !== 'data' && kind !== 'exports' && kind !== 'backups') throw new Error('フォルダーの種類が不正です。');
    const error = await shell.openPath(kind === 'data' ? repository.dataDirectory : kind === 'exports' ? repository.exportDirectory : repository.backupDirectory);
    if (error) throw new Error('フォルダーを開けませんでした: ' + error);
  });
  handle('studio:reveal', async () => {
    const latest = (await repository.read()).exports.at(-1);
    if (!latest) throw new Error('ZIPがまだ書き出されていません。');
    const path = resolve(latest.zipPath);
    if (!path.startsWith(resolve(repository.exportDirectory) + sep)) throw new Error('ZIPの保存場所が想定外です。');
    await stat(path);
    shell.showItemInFolder(path);
  });
  handle('studio:backup-create', () => studio.createBackup());
  handle('studio:backup-list', () => studio.listBackups());
  handle('studio:backup-restore', name => studio.restoreBackup(name));
  window = new BrowserWindow({
    width: 1440, height: 940, minWidth: 1080, minHeight: 720,
    backgroundColor: '#f4f6fb', title: 'Affiliate Card Studio', autoHideMenuBar: true,
    webPreferences: { preload: join(mainDir, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  window.removeMenu();
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('closed', () => { window = null; });
  await window.loadURL('app://studio/index.html');
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { window?.show(); window?.focus(); });
  app.whenReady().then(start).catch(async error => {
    const message = error instanceof Error ? error.message : String(error);
    await writeFile(join(runtime, 'logs', 'startup-error.txt'), message, 'utf8');
    if (process.env.ACS_AUTOMATION !== '1') dialog.showErrorBox('起動できませんでした', message);
    app.exit(1);
  });
  app.on('window-all-closed', () => app.quit());
}
