import { cp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { zipSync, unzipSync } from 'fflate';
const projectVersion = JSON.parse(await readFile(resolve('package.json'), 'utf8')).version;
if (!/^\d+\.\d+\.\d+$/.test(projectVersion)) throw new Error('package.json version is invalid');
const release = resolve('release');
const output = join(release, 'package-' + randomUUID(), 'AffiliateCardStudio');
if (!output.startsWith(release + '\\') && !output.startsWith(release + '/')) throw new Error('Unsafe package directory');
await mkdir(output, { recursive: true });
await cp(resolve('node_modules/electron/dist'), output, { recursive: true });
const executable = join(output, 'Affiliate Card Studio.exe');
await rename(join(output, 'electron.exe'), executable);
const appRoot = join(output, 'resources', 'app');
await mkdir(appRoot, { recursive: true });
await cp(resolve('build'), join(appRoot, 'build'), { recursive: true });
await mkdir(join(appRoot, 'node_modules'), { recursive: true });
await cp(resolve('node_modules/fflate'), join(appRoot, 'node_modules', 'fflate'), { recursive: true });
await writeFile(join(appRoot, 'package.json'), JSON.stringify({
  name: 'affiliate-card-studio', productName: 'Affiliate Card Studio', version: projectVersion,
  type: 'module', main: 'build/main/main.js', dependencies: { fflate: '0.8.3' },
}, null, 2));
await cp(resolve('README.md'), join(output, 'README.md'));
const entries = {};
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await collect(path);
    else entries['AffiliateCardStudio/' + relative(output, path).replaceAll('\\', '/')] = new Uint8Array(await readFile(path));
  }
}
await collect(output);
const zipPath = join(release, 'AffiliateCardStudio-' + projectVersion + '-win-x64.zip');
await writeFile(zipPath, zipSync(entries, { level: 6 }));
const bytes = await readFile(zipPath);
const unpacked = unzipSync(bytes);
const hash = value => createHash('sha256').update(value).digest('hex');
if (Object.keys(entries).length !== Object.keys(unpacked).length || Object.entries(entries).some(([path, data]) => !unpacked[path] || hash(data) !== hash(unpacked[path]))) throw new Error('Portable ZIP integrity check failed');
await writeFile(join(release, 'package-result.json'), JSON.stringify({ executable, zipPath, files: Object.keys(entries).length, sha256: hash(bytes), packagedAt: new Date().toISOString() }, null, 2));
console.log(JSON.stringify({ executable, zipPath, files: Object.keys(entries).length, sha256: hash(bytes) }));
