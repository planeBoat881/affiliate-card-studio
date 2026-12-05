import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { zipSync, unzipSync } from 'fflate';
import type { AppState, CardContent, CardVersion, Crop, Draft, ExportRecord, Library } from '../shared/model.js';
import { Repository } from './repository.js';
import { assertCode, normalizeOriginInput, parseContent, validateTarget } from './validation.js';
import { createBackup, listBackups, restoreBackup } from './backup.js';
import { baseFiles, buildSite, digest, validateSiteLimits, type SiteFiles } from './site.js';

export interface ImageRenderer { render(bytes: Buffer, crop: Crop): Promise<Buffer> }
export class Studio {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(readonly repo: Repository, private images: ImageRenderer) {}
  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action);
    this.queue = result.catch(() => undefined);
    return result;
  }
  async state(): Promise<AppState> {
    return { library: await this.repo.read(), dataDirectory: this.repo.dataDirectory, exportDirectory: this.repo.exportDirectory, backupDirectory: this.repo.backupDirectory, notice: this.repo.notice };
  }
  saveDraft(input: unknown) {
    return this.exclusive(async () => {
      const library = await this.repo.read();
      const content = parseContent(input, library.origin);
      await this.repo.loadImage(content.sourceHash, 'source');
      const draftId = (input as { id?: unknown }).id;
      const now = new Date().toISOString();
      if (draftId !== undefined) {
        const draft = library.drafts.find(d => d.id === draftId);
        if (!draft) throw new Error('編集対象の下書きが見つかりません。');
        Object.assign(draft, content, { updatedAt: now });
      } else library.drafts.push({ ...content, id: randomUUID(), createdAt: now, updatedAt: now });
      await this.repo.save(library); return this.state();
    });
  }
  duplicateDraft(id: string) {
    return this.exclusive(async () => {
      const library = await this.repo.read();
      const draft = library.drafts.find(d => d.id === id);
      if (!draft) throw new Error('複製対象が見つかりません。');
      const now = new Date().toISOString();
      library.drafts.push({ ...structuredClone(draft), id: randomUUID(), title: [...draft.title].slice(0, 65).join('') + ' コピー', createdAt: now, updatedAt: now });
      await this.repo.save(library); return this.state();
    });
  }
  deleteDraft(id: string) {
    return this.exclusive(async () => {
      const library = await this.repo.read();
      if (library.versions.some(v => v.cardId === id)) throw new Error('発行済みカードは削除できません。旧版一覧から停止してください。');
      if (!library.drafts.some(d => d.id === id)) throw new Error('下書きが見つかりません。');
      library.drafts = library.drafts.filter(d => d.id !== id);
      await this.repo.save(library); return this.state();
    });
  }
  stopVersion(code: string) {
    return this.exclusive(async () => {
      assertCode(code);
      const library = await this.repo.read();
      if (!library.versions.some(v => v.code === code)) throw new Error('停止対象が見つかりません。');
      library.stops[code] ??= new Date().toISOString();
      await this.repo.save(library); return this.state();
    });
  }
  setOrigin(input: string) {
    return this.exclusive(async () => {
      const library = await this.repo.read();
      const origin = normalizeOriginInput(input);
      if (library.versions.length && library.origin !== origin) throw new Error('発行後は公開先を変更できません。初版ではドメイン移行に対応していません。');
      for (const draft of library.drafts) validateTarget(draft.targetUrl, origin);
      library.origin = origin;
      await this.repo.save(library); return this.state();
    });
  }
  private async persistExport(library: Library, files: SiteFiles, kind: ExportRecord['kind']) {
    validateSiteLimits(files);
    const bytes = zipSync(Object.fromEntries(files), { level: 6 });
    const unpacked = unzipSync(bytes);
    if (Object.keys(unpacked).length !== files.size || [...files].some(([path, value]) => !unpacked[path] || digest(unpacked[path]!) !== digest(value))) throw new Error('ZIPの内容検証に失敗しました。');
    const id = randomUUID();
    const zipPath = await this.repo.writeExport(id, bytes);
    const disk = await readFile(zipPath);
    if (digest(disk) !== digest(bytes)) throw new Error('保存したZIPの検証に失敗しました。');
    library.exports.push({
      id, kind, createdAt: new Date().toISOString(), origin: library.origin, zipPath,
      files: [...files].map(([path, value]) => ({ path, hash: digest(value), bytes: value.byteLength })),
      versions: kind === 'site' ? library.versions.map(v => ({ code: v.code, stopped: Boolean(library.stops[v.code]) })) : [],
    });
    await this.repo.save(library);
    return this.state();
  }
  exportBootstrap() {
    return this.exclusive(async () => this.persistExport(await this.repo.read(), baseFiles(), 'bootstrap'));
  }
  exportSite(ids: string[]) {
    return this.exclusive(async () => {
      if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) throw new Error('書き出し対象が不正です。');
      const library = await this.repo.read();
      if (!library.origin) throw new Error('公開先URLを設定してください。');
      const existing = new Set(library.versions.map(v => v.code));
      for (const id of ids) {
        const draft = library.drafts.find(d => d.id === id);
        if (!draft) throw new Error('書き出し対象の下書きが見つかりません。');
        const content: CardContent = parseContent(draft, library.origin);
        const image = await this.images.render(await this.repo.loadImage(content.sourceHash, 'source'), content.crop);
        const imageHash = await this.repo.addRendered(image);
        const fingerprint = digest(JSON.stringify({ content, imageHash }));
        const previous = library.versions.findLast(v => v.cardId === draft.id);
        if (previous?.fingerprint === fingerprint && !library.stops[previous.code]) continue;
        const code = await this.repo.issueCode(existing); existing.add(code);
        const version: CardVersion = { id: randomUUID(), cardId: draft.id, code, createdAt: new Date().toISOString(), fingerprint, imageHash, content };
        library.versions.push(version);
      }
      if (!library.versions.length) throw new Error('書き出すカードを選択してください。');
      const files = await buildSite(library, hash => this.repo.loadImage(hash, 'rendered'));
      await this.persistExport(library, files, 'site');
      try { await createBackup(this.repo, 'export'); }
      catch (error) { this.repo.notice = 'ZIPは書き出しましたが、自動バックアップに失敗しました: ' + (error instanceof Error ? error.message : String(error)); }
      return this.state();
    });
  }
  createBackup() {
    return this.exclusive(async () => { await createBackup(this.repo, 'manual'); return listBackups(this.repo); });
  }
  listBackups() {
    return this.exclusive(() => listBackups(this.repo));
  }
  restoreBackup(name: unknown) {
    return this.exclusive(async () => { await restoreBackup(this.repo, name); return this.state(); });
  }
}
export function draftContent(draft: Draft): CardContent {
  const { title, description, targetUrl, sourceHash, crop, cushion, cta } = draft;
  return { title, description, targetUrl, sourceHash, crop, cushion, cta };
}
