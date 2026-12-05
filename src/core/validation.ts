import type { CardContent, Library } from '../shared/model.js';

const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v);
const date = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
export function assertCode(code: unknown): asserts code is string {
  if (typeof code !== 'string' || !/^[a-z0-9]{8}$/.test(code)) throw new Error('短縮コードが不正です。');
}
export function assertHash(value: unknown): asserts value is string {
  if (!hash(value)) throw new Error('画像の識別子が不正です。');
}
export function parseOrigin(input: unknown): string {
  if (typeof input !== 'string') throw new Error('公開先URLを入力してください。');
  let url: URL;
  try { url = new URL(input.trim()); } catch { throw new Error('公開先URLの形式が正しくありません。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('公開先は https:// から始まるドメインまでを入力してください。');
  }
  return url.origin;
}
export function normalizeOriginInput(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw new Error('公開先URLを入力してください。');
  let url: URL;
  try { url = new URL(input.trim()); } catch { throw new Error('公開先URLの形式が正しくありません。'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('公開先は https:// から始まるURLを入力してください。');
  return parseOrigin(url.origin);
}
export function validateTarget(input: unknown, origin: string): string {
  if (typeof input !== 'string') throw new Error('リンク先URLを入力してください。');
  const value = input.trim();
  if (!value || [...value].some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127 || char === '\\')) throw new Error('URLに空白・制御文字・バックスラッシュは使用できません。');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('リンク先URLの形式が正しくありません。'); }
  if (!value.startsWith('https://') || url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    throw new Error('リンク先は認証情報を含まないHTTPSの絶対URLにしてください。');
  }
  if (origin && url.origin === origin) {
    let pathname: string;
    try { pathname = decodeURIComponent(url.pathname); }
    catch (error) { throw new Error('自サイトURLのパスが不正です。', { cause: error }); }
    if (/^\/[a-z0-9]{8}(?:\/(?:index\.html)?)?$/.test(pathname)) {
      throw new Error('自サイトの短縮URLをリンク先に設定できません。元のリンク先URLを入力してください。');
    }
  }
  return value;
}
export function parseContent(input: unknown, origin: string): CardContent {
  if (!object(input)) throw new Error('カードの入力が不正です。');
  const text = (key: string, max: number, required = false) => {
    const value = input[key];
    if (typeof value !== 'string' || [...value.trim()].length > max || (required && !value.trim())) throw new Error(key + ' の入力を確認してください。');
    return value.trim();
  };
  assertHash(input.sourceHash);
  const crop = input.crop;
  if (!object(crop) || !['x', 'y', 'zoom'].every(k => typeof crop[k] === 'number' && Number.isFinite(crop[k]))) throw new Error('切り抜き位置が不正です。');
  const { x, y, zoom } = crop as unknown as { x: number; y: number; zoom: number };
  if (x < 0 || x > 1 || y < 0 || y > 1 || zoom < 1 || zoom > 4) throw new Error('切り抜き位置が範囲外です。');
  if (typeof input.cushion !== 'boolean') throw new Error('クッション設定が不正です。');
  return {
    title: text('title', 70, true), description: text('description', 200),
    targetUrl: validateTarget(input.targetUrl, origin), sourceHash: input.sourceHash,
    crop: { x, y, zoom }, cushion: input.cushion, cta: text('cta', 60, true),
  };
}
export function parseLibrary(value: unknown): Library {
  if (!object(value) || value.schemaVersion !== 1 || typeof value.origin !== 'string' ||
      !Array.isArray(value.drafts) || !Array.isArray(value.versions) || !object(value.stops) ||
      !Array.isArray(value.exports) || !Array.isArray(value.checks)) throw new Error('管理データの形式が不正です。');
  const origin = value.origin ? parseOrigin(value.origin) : '';
  const draftIds = new Set<string>();
  const codes = new Set<string>();
  for (const draft of value.drafts) {
    if (!object(draft) || !id(draft.id) || !date(draft.createdAt) || !date(draft.updatedAt) || draftIds.has(draft.id)) throw new Error('下書きデータが不正です。');
    parseContent(draft, origin); draftIds.add(draft.id);
  }
  for (const version of value.versions) {
    if (!object(version) || !id(version.id) || !id(version.cardId) || !date(version.createdAt) ||
        !hash(version.fingerprint) || !hash(version.imageHash) || !draftIds.has(version.cardId)) throw new Error('確定版データが不正です。');
    assertCode(version.code);
    if (codes.has(version.code)) throw new Error('短縮コードが重複しています。');
    codes.add(version.code); parseContent(version.content, origin);
  }
  for (const [code, at] of Object.entries(value.stops)) {
    if (!codes.has(code) || !date(at)) throw new Error('停止記録が不正です。');
  }
  const exportIds = new Set<string>();
  for (const entry of value.exports) {
    if (!object(entry) || !id(entry.id) || !date(entry.createdAt) || !['bootstrap', 'site'].includes(String(entry.kind)) ||
        typeof entry.origin !== 'string' || typeof entry.zipPath !== 'string' || !Array.isArray(entry.files) || !Array.isArray(entry.versions)) throw new Error('書き出し記録が不正です。');
    if (entry.origin) parseOrigin(entry.origin);
    const paths = new Set<string>();
    for (const file of entry.files) {
      if (!object(file) || typeof file.path !== 'string' || !/^[a-zA-Z0-9/_\-.]+$/.test(file.path) ||
          file.path.startsWith('/') || file.path.split('/').includes('..') || !hash(file.hash) ||
          typeof file.bytes !== 'number' || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || paths.has(file.path)) throw new Error('書き出しファイル記録が不正です。');
      paths.add(file.path);
    }
    for (const item of entry.versions) {
      if (!object(item) || !codes.has(String(item.code)) || typeof item.stopped !== 'boolean') throw new Error('書き出し版の記録が不正です。');
    }
    if (exportIds.has(entry.id)) throw new Error('書き出し記録が重複しています。');
    exportIds.add(entry.id);
  }
  for (const check of value.checks) {
    if (!object(check) || !id(check.id) || !exportIds.has(String(check.exportId)) || !date(check.checkedAt) ||
        typeof check.ok !== 'boolean' || !Array.isArray(check.items) || !check.items.length) throw new Error('公開確認記録が不正です。');
    for (const item of check.items) {
      if (!object(item) || typeof item.path !== 'string' || typeof item.ok !== 'boolean' || typeof item.message !== 'string') throw new Error('公開確認項目が不正です。');
    }
    if (check.ok !== check.items.every(item => (item as { ok: boolean }).ok)) throw new Error('公開確認結果に矛盾があります。');
  }
  return value as unknown as Library;
}
