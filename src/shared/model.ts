export interface Crop { x: number; y: number; zoom: number }
export interface CardContent {
  title: string;
  description: string;
  targetUrl: string;
  sourceHash: string;
  crop: Crop;
  cushion: boolean;
  cta: string;
}
export interface Draft extends CardContent {
  id: string;
  createdAt: string;
  updatedAt: string;
}
export interface CardVersion {
  id: string;
  cardId: string;
  code: string;
  createdAt: string;
  fingerprint: string;
  imageHash: string;
  content: CardContent;
}
export interface FileDigest { path: string; hash: string; bytes: number }
export interface ExportVersion { code: string; stopped: boolean }
export interface ExportRecord {
  id: string;
  kind: 'bootstrap' | 'site';
  createdAt: string;
  origin: string;
  zipPath: string;
  files: FileDigest[];
  versions: ExportVersion[];
}
export interface CheckItem { path: string; ok: boolean; message: string }
export interface PublicCheck {
  id: string;
  exportId: string;
  checkedAt: string;
  ok: boolean;
  items: CheckItem[];
}
export interface Library {
  schemaVersion: 1;
  origin: string;
  drafts: Draft[];
  versions: CardVersion[];
  stops: Record<string, string>;
  exports: ExportRecord[];
  checks: PublicCheck[];
}
export interface AppState {
  library: Library;
  dataDirectory: string;
  exportDirectory: string;
  backupDirectory: string;
  notice: string | null;
}
export type BackupReason = 'manual' | 'export' | 'pre-restore';
export interface BackupInfo {
  name: string;
  createdAt: string;
  reason: BackupReason;
  drafts: number;
  versions: number;
  bytes: number;
  valid: boolean;
}
export type GuideStage = 'bootstrap' | 'origin' | 'firstCard' | 'export' | 'ready';
export interface ImportedImage { sourceHash: string; dataUrl: string; width: number; height: number }
export interface StudioApi {
  getState(): Promise<AppState>;
  saveDraft(input: CardContent & { id?: string }): Promise<AppState>;
  duplicateDraft(id: string): Promise<AppState>;
  deleteDraft(id: string): Promise<AppState>;
  stopVersion(code: string): Promise<AppState>;
  setOrigin(origin: string): Promise<AppState>;
  importImage(): Promise<ImportedImage | null>;
  readImage(hash: string, kind: 'source' | 'rendered'): Promise<string>;
  exportSite(ids: string[]): Promise<AppState>;
  exportBootstrap(): Promise<AppState>;
  copyText(text: string): Promise<void>;
  openFolder(kind: 'data' | 'exports' | 'backups'): Promise<void>;
  revealLatestExport(): Promise<void>;
  createBackup(): Promise<BackupInfo[]>;
  listBackups(): Promise<BackupInfo[]>;
  restoreBackup(name: string): Promise<AppState>;
}
export const DEFAULT_CROP: Crop = { x: 0.5, y: 0.5, zoom: 1 };
export function cropRect(width: number, height: number, crop: Crop) {
  const ratio = 1200 / 630;
  const baseWidth = Math.min(width, height * ratio);
  const cropWidth = Math.max(1, Math.floor(baseWidth / crop.zoom));
  const cropHeight = Math.max(1, Math.floor(cropWidth / ratio));
  return {
    x: Math.round((width - cropWidth) * crop.x),
    y: Math.round((height - cropHeight) * crop.y),
    width: cropWidth, height: cropHeight,
  };
}
export function latestVersion(library: Library, cardId: string) {
  return library.versions.findLast(v => v.cardId === cardId);
}
export function statusFor(library: Library, version?: CardVersion): string {
  if (!version) return '下書き';
  const stopped = Boolean(library.stops[version.code]);
  const receipt = library.exports.findLast(e => e.kind === 'site');
  const included = receipt?.versions.find(v => v.code === version.code);
  if (!included || included.stopped !== stopped) return stopped ? '停止反映待ち' : '未書き出し';
  return stopped ? '停止済み' : '書き出し済み';
}
export function nextStep(library: Library): GuideStage {
  if (!library.origin) return library.exports.some(e => e.kind === 'bootstrap') ? 'origin' : 'bootstrap';
  if (!library.drafts.length) return 'firstCard';
  const site = library.exports.findLast(e => e.kind === 'site');
  if (!site) return 'export';
  const included = new Map(site.versions.map(v => [v.code, v.stopped]));
  if (library.versions.some(v => included.get(v.code) !== Boolean(library.stops[v.code]))) return 'export';
  return 'ready';
}
