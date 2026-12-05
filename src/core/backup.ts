import { randomBytes } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import type { BackupInfo, BackupReason, Library } from '../shared/model.js';
import type { Repository } from './repository.js';
import { digest } from './site.js';
import { parseLibrary } from './validation.js';

const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
const NAME = /^acs-backup-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)-(manual|export|pre-restore)-[a-f0-9]{4}\.zip$/;
const DATA_PATH = /^data\/(?:library\.json|library\.json\.backup|issued-codes\.txt|source\/[a-f0-9]{64}\.png|rendered\/[a-f0-9]{64}\.jpg)$/;
const IMAGE_PATH = /^data\/(source|rendered)\/([a-f0-9]{64})\.(?:png|jpg)$/;

interface ManifestFile { path: string; hash: string; bytes: number }
interface Manifest { formatVersion: 1; createdAt: string; reason: BackupReason; drafts: number; versions: number; files: ManifestFile[] }
interface ParsedBackup { manifest: Manifest; library: Library; codes: string[]; files: Record<string, Uint8Array> }

function assertName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error('バックアップの指定が不正です。');
}
function parseCodes(raw: string): string[] {
  const codes = raw.split('\n').filter(Boolean);
  if ((raw && !raw.endsWith('\n')) || codes.some(code => !/^[a-z0-9]{8}$/.test(code)) || new Set(codes).size !== codes.length) {
    throw new Error('バックアップ内の発行台帳が不正です。');
  }
  return codes;
}
async function collect(repo: Repository): Promise<Record<string, Uint8Array>> {
  const paths = ['library.json', 'library.json.backup', 'issued-codes.txt'];
  for (const kind of ['source', 'rendered']) {
    for (const entry of await readdir(join(repo.dataDirectory, kind))) paths.push(kind + '/' + entry);
  }
  const selected = paths.filter(path => DATA_PATH.test('data/' + path));
  let total = 0;
  const present: string[] = [];
  for (const path of selected) {
    try { total += (await stat(join(repo.dataDirectory, path))).size; present.push(path); }
    catch (error) {
      // Only the rolling library backup may legitimately be absent (fresh install).
      if (path !== 'library.json.backup' || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (total > MAX_BACKUP_BYTES) throw new Error('管理データが512MiBを超えているため、アプリ内バックアップを作成できません。データフォルダーを直接コピーして退避してください。');
  const files: Record<string, Uint8Array> = {};
  for (const path of present) files['data/' + path] = await readFile(join(repo.dataDirectory, path));
  return files;
}
function parseBackup(bytes: Uint8Array): ParsedBackup {
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(bytes); } catch (error) { throw new Error('バックアップZIPを展開できません。', { cause: error }); }
  const rawManifest = files['manifest.json'];
  if (!rawManifest) throw new Error('バックアップに manifest.json がありません。');
  let manifest: Manifest;
  try { manifest = JSON.parse(Buffer.from(rawManifest).toString('utf8')) as Manifest; }
  catch (error) { throw new Error('バックアップの manifest.json を読み取れません。', { cause: error }); }
  if (manifest?.formatVersion !== 1 || !Array.isArray(manifest.files) || !['manual', 'export', 'pre-restore'].includes(manifest.reason) || !Number.isFinite(Date.parse(manifest.createdAt))) {
    throw new Error('バックアップの形式が不正です。');
  }
  const listed = new Set<string>();
  for (const file of manifest.files) {
    if (typeof file?.path !== 'string' || !DATA_PATH.test(file.path) || listed.has(file.path)) throw new Error('バックアップに想定外のファイルが含まれています。');
    const data = files[file.path];
    if (!data || data.byteLength !== file.bytes || digest(data) !== file.hash) throw new Error('バックアップの内容が記録と一致しません: ' + file.path);
    listed.add(file.path);
  }
  for (const path of Object.keys(files)) {
    if (path !== 'manifest.json' && !listed.has(path)) throw new Error('バックアップに想定外のファイルが含まれています。');
  }
  for (const path of listed) {
    const image = IMAGE_PATH.exec(path);
    if (image && digest(files[path]!) !== image[2]) throw new Error('バックアップ内の画像が識別子と一致しません。');
  }
  const rawLibrary = files['data/library.json'];
  const rawCodes = files['data/issued-codes.txt'];
  if (!rawLibrary || !rawCodes) throw new Error('バックアップに管理データまたは発行台帳がありません。');
  const library = parseLibrary(JSON.parse(Buffer.from(rawLibrary).toString('utf8')));
  const codes = parseCodes(Buffer.from(rawCodes).toString('utf8'));
  if (library.versions.some(version => !codes.includes(version.code))) throw new Error('バックアップの発行台帳が管理データと一致しません。');
  if (library.drafts.length !== manifest.drafts || library.versions.length !== manifest.versions) throw new Error('バックアップの件数記録が内容と一致しません。');
  for (const hash of new Set(library.drafts.map(draft => draft.sourceHash))) {
    if (!files['data/source/' + hash + '.png']) throw new Error('バックアップにカード画像が不足しています。');
  }
  for (const hash of new Set(library.versions.map(version => version.imageHash))) {
    if (!files['data/rendered/' + hash + '.jpg']) throw new Error('バックアップに書き出し画像が不足しています。');
  }
  return { manifest, library, codes, files };
}

export async function createBackup(repo: Repository, reason: BackupReason): Promise<string> {
  const library = await repo.read();
  const files = await collect(repo);
  const createdAt = new Date().toISOString();
  const manifest: Manifest = {
    formatVersion: 1, createdAt, reason, drafts: library.drafts.length, versions: library.versions.length,
    files: Object.entries(files).map(([path, data]) => ({ path, hash: digest(data), bytes: data.byteLength })),
  };
  const bytes = zipSync({ ...files, 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2)) }, { level: 6 });
  parseBackup(bytes);
  const name = 'acs-backup-' + createdAt.replace(/[:.]/g, '-') + '-' + reason + '-' + randomBytes(2).toString('hex') + '.zip';
  const path = join(repo.backupDirectory, name);
  await repo.atomicWrite(path, bytes);
  if (digest(await readFile(path)) !== digest(bytes)) throw new Error('保存したバックアップの検証に失敗しました。');
  return name;
}

export async function listBackups(repo: Repository): Promise<BackupInfo[]> {
  const result: BackupInfo[] = [];
  for (const name of await readdir(repo.backupDirectory)) {
    const match = NAME.exec(name);
    if (!match) continue;
    const bytes = await readFile(join(repo.backupDirectory, name));
    const stamp = match[1]!.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/, 'T$1:$2:$3.$4Z');
    const base = { name, createdAt: stamp, reason: match[2] as BackupReason, bytes: bytes.byteLength };
    try {
      const { manifest } = parseBackup(bytes);
      result.push({ ...base, createdAt: manifest.createdAt, drafts: manifest.drafts, versions: manifest.versions, valid: true });
    } catch {
      // A damaged archive stays visible so it is not mistaken for a usable generation.
      result.push({ ...base, drafts: 0, versions: 0, valid: false });
    }
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function restoreBackup(repo: Repository, name: unknown): Promise<void> {
  assertName(name);
  const backup = parseBackup(await readFile(join(repo.backupDirectory, name)));
  await createBackup(repo, 'pre-restore');
  // Images are content-addressed, so adding them never changes an existing card.
  for (const [path, data] of Object.entries(backup.files)) {
    const image = IMAGE_PATH.exec(path);
    if (!image) continue;
    if (image[1] === 'source') await repo.addSource(data);
    else await repo.addRendered(data);
  }
  // The ledger only grows: codes issued after the backup must never be handed out again.
  await repo.mergeIssuedCodes(backup.codes);
  await repo.save(backup.library);
}
