import { _electron as electron } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const release = JSON.parse(await readFile('release/package-result.json', 'utf8'));
const env = Object.fromEntries(Object.entries(process.env).filter(([, value]) => typeof value === 'string'));
delete env.ELECTRON_RUN_AS_NODE;
delete env.ACS_DATA_DIR;
delete env.ACS_EXECUTABLE;
const application = await electron.launch({ executablePath: release.executable, args: [], env: { ...env, ACS_AUTOMATION: '1' }, timeout: 120000 });
try {
  const page = await application.firstWindow({ timeout: 120000 });
  await page.getByRole('heading', { name: 'カード管理', exact: true }).waitFor({ timeout: 30000 });
  const state = await page.evaluate(() => Reflect.get(globalThis, 'studio').getState());
  const runtime = await application.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion(), executable: process.execPath, electron: process.versions.electron, node: process.versions.node }));
  assert.equal(runtime.packaged, true);
  assert.equal(runtime.executable, release.executable);
  assert.match(state.dataDirectory.replaceAll('\\', '/'), /AffiliateCardStudio\/data$/);
  assert.equal(state.library.origin, '');
  assert.equal(state.library.drafts.length, 0);
  assert.equal(state.library.versions.length, 0);
  await mkdir('reports', { recursive: true });
  await page.screenshot({ path: resolve('reports/first-launch.png'), fullPage: true });
  await writeFile('work/production-smoke.json', JSON.stringify({ passed: true, checkedAt: new Date().toISOString(), runtime, dataDirectory: state.dataDirectory, drafts: state.library.drafts.length, versions: state.library.versions.length }, null, 2));
  console.log('Packaged application starts with the default data directory and an empty user library.');
} finally { await application.close(); }
