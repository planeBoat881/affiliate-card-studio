import { mkdir, readFile, open, rename, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Library } from '../shared/model.js';
import { parseLibrary, assertHash } from './validation.js';
import { digest, makeCode } from './site.js';

export class Repository {
  notice: string | null = null;
  readonly dataDirectory: string;
  readonly exportDirectory: string;
  readonly backupDirectory: string;
  constructor(readonly root: string) {
    this.dataDirectory = join(root, 'data');
    this.exportDirectory = join(root, 'exports');
    this.backupDirectory = join(root, 'backups');
  }
  private get libraryPath() { return join(this.dataDirectory, 'library.json'); }
  async initialize() {
    await Promise.all([
      mkdir(join(this.dataDirectory, 'source'), { recursive: true }),
      mkdir(join(this.dataDirectory, 'rendered'), { recursive: true }),
      mkdir(this.exportDirectory, { recursive: true }),
      mkdir(this.backupDirectory, { recursive: true }),
    ]);
    try { await this.read(); }
    catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      let backup: Library;
      try { backup = parseLibrary(JSON.parse(await readFile(this.libraryPath + '.backup', 'utf8'))); }
      catch (backupError) {
        if (missing && (backupError as NodeJS.ErrnoException).code === 'ENOENT') {
          let issued: Set<string>;
          try { issued = await this.readIssuedCodes(); }
          catch (issuedError) {
            if ((issuedError as NodeJS.ErrnoException).code !== 'ENOENT') throw issuedError;
            issued = new Set();
            await this.atomicWrite(join(this.dataDirectory, 'issued-codes.txt'), Buffer.from(''));
          }
          if (issued.size) throw new Error('発行台帳は残っていますが管理データがありません。空のデータで上書きせず、バックアップから復旧してください。', { cause: backupError });
          await this.save({ schemaVersion: 1, origin: '', drafts: [], versions: [], stops: {}, exports: [], checks: [] }, false);
          return;
        }
        throw new Error('管理データを読み込めません。元のファイルを保持しています。データフォルダーで library.json とバックアップを確認してください。', { cause: backupError });
      }
      if (!missing) await copyFile(this.libraryPath, this.libraryPath + '.corrupt-' + randomUUID() + '.json');
      await this.save(backup, false);
      this.notice = '管理データの欠損または破損を検出し、直前の正常なバックアップから復元しました。破損した元ファイルがあった場合は、そのファイルも保持しています。';
    }
    const codes = await this.readIssuedCodes();
    if ((await this.read()).versions.some(version => !codes.has(version.code))) throw new Error('短縮コードの発行台帳が管理データと一致しません。データフォルダーを保持して復旧してください。');
  }
  async read(): Promise<Library> {
    return parseLibrary(JSON.parse(await readFile(this.libraryPath, 'utf8')));
  }
  async save(library: Library, backup = true) {
    parseLibrary(library);
    if (backup) {
      const previous = await this.read();
      await this.atomicWrite(this.libraryPath + '.backup', Buffer.from(JSON.stringify(previous, null, 2)));
    }
    await this.atomicWrite(this.libraryPath, Buffer.from(JSON.stringify(library, null, 2)));
  }
  async atomicWrite(path: string, data: Uint8Array) {
    const temp = path + '.' + randomUUID() + '.tmp';
    const handle = await open(temp, 'wx');
    try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
    await rename(temp, path);
  }
  async addSource(bytes: Uint8Array) {
    const hash = digest(bytes);
    await this.atomicWrite(join(this.dataDirectory, 'source', hash + '.png'), bytes);
    return hash;
  }
  async loadImage(hash: string, kind: 'source' | 'rendered') {
    assertHash(hash);
    const bytes = await readFile(join(this.dataDirectory, kind, hash + (kind === 'source' ? '.png' : '.jpg')));
    if (digest(bytes) !== hash) throw new Error('保存画像の内容が識別子と一致しません。');
    return bytes;
  }
  async addRendered(bytes: Uint8Array) {
    const hash = digest(bytes);
    await this.atomicWrite(join(this.dataDirectory, 'rendered', hash + '.jpg'), bytes);
    return hash;
  }
  async writeExport(id: string, bytes: Uint8Array) {
    const path = join(this.exportDirectory, 'site-' + id + '.zip');
    await this.atomicWrite(path, bytes);
    return path;
  }
  async readIssuedCodes() {
    const raw = await readFile(join(this.dataDirectory, 'issued-codes.txt'), 'utf8');
    if (raw && !raw.endsWith('\n')) throw new Error('短縮コード発行台帳の書き込みが中断されています。データを保持して復旧してください。');
    const values = raw.split('\n').filter(Boolean);
    if (values.some(code => !/^[a-z0-9]{8}$/.test(code)) || new Set(values).size !== values.length) throw new Error('短縮コード発行台帳が不正です。');
    return new Set(values);
  }
  async mergeIssuedCodes(codes: Iterable<string>) {
    const merged = [...new Set([...await this.readIssuedCodes(), ...codes])];
    if (merged.some(code => !/^[a-z0-9]{8}$/.test(code))) throw new Error('短縮コード発行台帳が不正です。');
    await this.atomicWrite(join(this.dataDirectory, 'issued-codes.txt'), Buffer.from(merged.map(code => code + '\n').join('')));
  }
  async issueCode(existing: Set<string>) {
    const issued = await this.readIssuedCodes();
    const code = makeCode(new Set([...issued, ...existing]));
    const handle = await open(join(this.dataDirectory, 'issued-codes.txt'), 'a');
    try { await handle.writeFile(code + '\n'); await handle.sync(); } finally { await handle.close(); }
    return code;
  }
}
