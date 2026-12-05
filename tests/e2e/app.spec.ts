import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { unzipSync } from 'fflate';
import type { AppState } from '../../src/shared/model';

let application: ElectronApplication;
let page: Page;
let dataRoot: string;
let imagePath: string;
let exported: AppState;
const target = 'https://merchant.example/offer?ref=example&sig=%2F%2b%2B+abc&n=1&n=2#invite%2F123';
async function launch() {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  delete env.ELECTRON_RUN_AS_NODE;
  application = await electron.launch({
    executablePath: process.env.ACS_EXECUTABLE || resolve('node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'),
    args: process.env.ACS_EXECUTABLE ? [] : [resolve('.')], env: { ...env, ACS_DATA_DIR: dataRoot, ACS_AUTOMATION: '1' }, timeout: 120000,
  });
  page = await application.firstWindow({ timeout: 120000 });
  await expect(page.getByRole('heading', { name: 'カード管理', exact: true })).toBeVisible();
  const runtime = await application.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion(), executable: process.execPath, electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }));
  if (process.env.ACS_EXECUTABLE) expect(runtime.packaged).toBe(true);
  await writeFile(resolve('work/e2e/runtime-evidence.json'), JSON.stringify(runtime, null, 2));
}
test.beforeAll(async () => {
  await mkdir(resolve('work/e2e'), { recursive: true });
  dataRoot = await mkdtemp(join(resolve('work/e2e'), 'runtime-'));
  await launch();
  const png = await application.evaluate(({ nativeImage }) => {
    const width = 600, height = 400;
    const pixels = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      pixels[at] = 220 - Math.floor(x / 7); pixels[at + 1] = 125 + Math.floor(y / 5); pixels[at + 2] = 40 + Math.floor(x / 4); pixels[at + 3] = 255;
    }
    return Array.from(nativeImage.createFromBitmap(pixels, { width, height }).toPNG());
  });
  imagePath = join(dataRoot, 'test-image.png');
  await writeFile(imagePath, Buffer.from(png));
});
test.afterAll(async () => { if (application) await application.close(); });
test.describe.serial('native app and published files', () => {
  test('creates, exports, edits, stops and reloads through the real Electron UI', async () => {
    expect(await page.evaluate(() => ({ require: typeof Reflect.get(window, 'require'), process: typeof Reflect.get(window, 'process') }))).toEqual({ require: 'undefined', process: 'undefined' });
    const guide = page.getByRole('region', { name: '次にやること' });
    await expect(guide.getByRole('heading', { name: '公開先を作るためのZIPを書き出します' })).toBeVisible();
    await page.screenshot({ path: resolve('work/e2e/guide-first-launch.png'), fullPage: true });
    await page.getByRole('button', { name: '設定・公開手順', exact: true }).click();
    await page.getByRole('textbox', { name: '公開先URL', exact: true }).fill('http://cards.example/abcd1234/');
    await page.getByRole('button', { name: '公開先を保存', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('https://');
    await page.getByRole('textbox', { name: '公開先URL', exact: true }).fill('https://cards.example/abcd1234/?from=paste');
    await page.getByRole('button', { name: '公開先を保存', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('公開先URLを保存しました');
    expect((await page.evaluate(() => window.studio.getState())).library.origin).toBe('https://cards.example');
    await expect(guide.getByRole('heading', { name: '最初のカードを作ります' })).toBeVisible();
    await page.getByRole('textbox', { name: '公開先URL', exact: true }).fill('https://cards.example');
    await page.getByRole('button', { name: '公開先を保存', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('公開先URLを保存しました');
    await page.getByRole('button', { name: '公開先作成用ZIPを書き出す', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('公開先作成用ZIPを保存しました');
    await page.getByRole('button', { name: 'カード管理', exact: true }).click();
    for (const cushion of [false, true]) {
      await page.getByRole('button', { name: '新しいカード', exact: true }).click();
      await application.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
      }, imagePath);
      await page.getByRole('button', { name: '画像を選択', exact: true }).click();
      await expect(page.getByRole('slider', { name: '左右の位置' })).toBeVisible();
      await page.getByRole('textbox', { name: /^タイトル/ }).fill(cushion ? 'アプリ招待 QA' : '通常リンク QA');
      await page.getByRole('textbox', { name: /^説明文/ }).fill('公開前の動作確認用カード');
      await page.getByRole('textbox', { name: /^リンク先URL/ }).fill(cushion ? 'https://invite.example/app?code=A%2BB#open' : target);
      if (cushion) await page.getByRole('checkbox', { name: 'クッションページを表示する' }).check();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: resolve('work/e2e/editor-' + (cushion ? 'cushion' : 'direct') + '.png'), fullPage: true });
      await page.getByRole('button', { name: '下書きを保存', exact: true }).click();
      await expect(page.getByRole('heading', { name: cushion ? 'アプリ招待 QA' : '通常リンク QA', exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: '書き出し', exact: true }).click();
    await page.getByRole('button', { name: '公開用ZIPを書き出す', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('ZIPを保存しました');
    let state = await page.evaluate(() => window.studio.getState());
    expect(state.library.versions).toHaveLength(2);
    const old = state.library.versions.find(v => !v.content.cushion)!;
    const imageSize = await application.evaluate(({ nativeImage }, file) => nativeImage.createFromPath(file).getSize(), join(dataRoot, 'data', 'rendered', old.imageHash + '.jpg'));
    expect(imageSize).toEqual({ width: 1200, height: 630 });
    const firstZip = await readFile(state.library.exports.at(-1)!.zipPath);
    expect(unzipSync(firstZip)[old.code + '/index.html']).toBeDefined();
    await page.getByRole('button', { name: 'カード管理', exact: true }).click();
    let card = page.locator('.library-card').filter({ has: page.getByRole('heading', { name: '通常リンク QA', exact: true }) });
    await card.getByRole('button', { name: '編集', exact: true }).click();
    await page.getByRole('textbox', { name: /^タイトル/ }).fill('通常リンク QA 改訂');
    await page.getByRole('slider', { name: '左右の位置' }).press('ArrowLeft');
    await page.getByRole('button', { name: '下書きを保存', exact: true }).click();
    await expect(page.getByRole('heading', { name: '通常リンク QA 改訂', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '書き出し', exact: true }).click();
    await page.getByRole('button', { name: '公開用ZIPを書き出す', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('ZIPを保存しました');
    state = await page.evaluate(() => window.studio.getState());
    expect(state.library.versions).toHaveLength(3);
    expect(state.library.drafts.find(draft => draft.id === old.cardId)!.crop.x).toBeCloseTo(0.49);
    await page.getByRole('button', { name: 'カード管理', exact: true }).click();
    card = page.locator('.library-card').filter({ has: page.getByRole('heading', { name: '通常リンク QA 改訂', exact: true }) });
    await card.getByRole('button', { name: '旧版・停止', exact: true }).click();
    await page.locator('.version-row').filter({ hasText: old.code }).getByRole('button', { name: '停止する', exact: true }).click();
    await page.getByRole('button', { name: 'このURLの停止を確定', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('停止を記録しました');
    await page.getByRole('button', { name: '書き出し', exact: true }).click();
    await page.getByRole('button', { name: '公開用ZIPを書き出す', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('ZIPを保存しました');
    exported = await page.evaluate(() => window.studio.getState());
    expect(exported.library.stops[old.code]).toBeTruthy();
    expect(exported.library.versions).toHaveLength(3);
    const files = unzipSync(await readFile(exported.library.exports.at(-1)!.zipPath));
    const stopped = Buffer.from(files[old.code + '/index.html']!).toString();
    expect(stopped).not.toMatch(/<a\s|<script|merchant\.example/);
    expect(exported.library.checks).toHaveLength(0);
    await page.screenshot({ path: resolve('work/e2e/export.png'), fullPage: true });
    await application.close();
    await launch();
    const reopened = await page.evaluate(() => window.studio.getState());
    expect(reopened.library.versions).toEqual(exported.library.versions);
    expect(reopened.library.stops).toEqual(exported.library.stops);
    await page.screenshot({ path: resolve('work/e2e/cards.png'), fullPage: true });
  });
  test('runs direct, cushion, stopped and no-JavaScript pages in Chromium without contacting affiliate services', async () => {
    const files = unzipSync(await readFile(exported.library.exports.at(-1)!.zipPath));
    const server: Server = createServer((request, response) => {
      const path = new URL(request.url!, 'http://localhost').pathname;
      const key = path === '/' ? 'index.html' : path.endsWith('/') ? path.slice(1) + 'index.html' : path.slice(1);
      const bytes = files[key];
      response.writeHead(bytes ? 200 : 404, {
        'Content-Type': key.endsWith('.js') ? 'application/javascript' : key.endsWith('.css') ? 'text/css' : key.endsWith('.jpg') ? 'image/jpeg' : 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      });
      response.end(bytes || files['404.html']);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('HTTP fixture unavailable');
    const origin = 'http://127.0.0.1:' + address.port;
    const nextWindow = application.waitForEvent('window');
    await application.evaluate(async ({ BrowserWindow }) => {
      const qaWindow = new BrowserWindow({ show: true, width: 900, height: 950, webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'qa-public' } });
      Reflect.set(globalThis, '__acsQaPublicWindow', qaWindow);
      await qaWindow.loadURL('about:blank');
    });
    const browser = await nextWindow;
    const targets: string[] = [];
    await browser.route('https://**/*', async route => {
      if (route.request().isNavigationRequest()) {
        targets.push(route.request().url());
        await route.fulfill({ contentType: 'text/html', body: '<h1>Captured destination</h1>' });
      } else await route.abort();
    });
    const direct = exported.library.versions.findLast(v => !v.content.cushion)!;
    const cushion = exported.library.versions.find(v => v.content.cushion)!;
    const stopped = exported.library.versions.find(v => exported.library.stops[v.code])!;
    try {
      let navigationNotice = '';
      await browser.goto(origin + '/' + direct.code + '/?url=https://attacker.example/#tamper', { waitUntil: 'domcontentloaded' }).catch(error => { navigationNotice = String(error); });
      await expect(browser).toHaveURL(direct.content.targetUrl);
      const directActualUrl = browser.url();
      expect(targets).toHaveLength(1);
      await browser.goto(origin + '/' + cushion.code + '/');
      await expect(browser.getByRole('link', { name: cushion.content.cta, exact: true })).toBeVisible();
      expect(targets).toHaveLength(1);
      await browser.screenshot({ path: resolve('work/e2e/public-cushion.png'), fullPage: true });
      await browser.getByRole('link', { name: cushion.content.cta, exact: true }).click();
      await expect(browser).toHaveURL(cushion.content.targetUrl);
      expect(targets).toHaveLength(2);
      await browser.goto(origin + '/' + stopped.code + '/');
      await expect(browser.getByRole('heading', { name: 'このリンクは終了しました' })).toBeVisible();
      await expect(browser.getByRole('link')).toHaveCount(0);
      const noJsWindow = application.waitForEvent('window');
      await application.evaluate(async ({ BrowserWindow }) => {
        const qaWindow = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'qa-no-js' } });
        Reflect.set(globalThis, '__acsQaNoJsWindow', qaWindow);
        await qaWindow.loadURL('about:blank');
      });
      const noJs = await noJsWindow;
      await noJs.route('https://**/*', route => route.abort());
      await noJs.goto(origin + '/' + direct.code + '/');
      expect(noJs.url()).toBe(origin + '/' + direct.code + '/');
      await expect(noJs.getByRole('link', { name: 'リンク先へ進む', exact: true })).toHaveAttribute('href', direct.content.targetUrl);
      await expect(browser.getByRole('heading', { name: 'このリンクは終了しました' })).toBeVisible();
      await writeFile(resolve('work/e2e/navigation-evidence.json'), JSON.stringify({ directActualUrl, capturedNavigationRequests: targets, navigationNotice, noJavaScriptUrl: noJs.url(), xPostVerified: false, physicalMobileVerified: false }, null, 2));
      await noJs.close();
    } finally {
      await browser.close();
      server.closeAllConnections();
      await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
    }
  });
  test('backs up, restores an earlier generation and keeps issued codes through the real UI', async () => {
    const guide = page.getByRole('region', { name: '次にやること' });
    await expect(guide.getByRole('heading', { name: 'ZIPを書き出しました' })).toBeVisible();
    await page.getByRole('button', { name: '設定・公開手順', exact: true }).click();
    const rows = page.locator('.backup-list .version-row');
    await expect(rows).toHaveCount(3);
    await page.getByRole('button', { name: '今すぐバックアップ', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('バックアップを作成しました');
    await expect(rows).toHaveCount(4);
    await page.screenshot({ path: resolve('work/e2e/backups.png'), fullPage: true });
    await rows.last().getByRole('button', { name: 'この時点に戻す', exact: true }).click();
    await page.getByRole('alertdialog', { name: '復元の確認' }).getByRole('button', { name: '復元を実行する', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('復元しました');
    await expect(rows).toHaveCount(5);
    const restored = await page.evaluate(() => window.studio.getState());
    expect(restored.library.versions).toHaveLength(2);
    expect(restored.library.stops).toEqual({});
    const ledger = (await readFile(join(dataRoot, 'data', 'issued-codes.txt'), 'utf8')).split('\n').filter(Boolean);
    expect(ledger).toEqual(expect.arrayContaining(exported.library.versions.map(version => version.code)));
    await application.close();
    await launch();
    const reopened = await page.evaluate(() => window.studio.getState());
    expect(reopened.library.versions).toEqual(restored.library.versions);
    expect(reopened.notice).toBeNull();
  });
});
