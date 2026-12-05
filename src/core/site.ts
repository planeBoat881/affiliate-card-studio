import { createHash, randomInt } from 'node:crypto';
import type { CardVersion, Library } from '../shared/model.js';

export type SiteFiles = Map<string, Uint8Array>;
export const digest = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
export const encode = (text: string) => Buffer.from(text, 'utf8');
export function makeCode(existing: Set<string>): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (let attempt = 0; attempt < 100; attempt++) {
    const code = Array.from({ length: 8 }, () => chars[randomInt(chars.length)]).join('');
    if (!existing.has(code)) return code;
  }
  throw new Error('短縮コードを発行できませんでした。');
}
export function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
export const REDIRECT_JS = "'use strict';\nconst link = document.getElementById('destination');\nif (document.body.dataset.mode === 'direct' && link) window.location.replace(link.getAttribute('href'));\n";
const PUBLIC_CSS = 'body{margin:0;background:#f5f6fa;color:#152034;font:16px system-ui,sans-serif;display:grid;min-height:100vh;place-items:center}main{width:min(92vw,680px);padding:40px 0;text-align:center}img{width:100%;height:auto;display:block;border-radius:20px}a{color:#2454d6}h1{font-size:clamp(22px,5vw,32px);overflow-wrap:anywhere}p{white-space:pre-wrap;line-height:1.8;overflow-wrap:anywhere}.image-link{display:block}.cta{display:block;padding:16px 22px;margin-top:24px;background:#2454d6;color:white;text-decoration:none;border-radius:12px;font-weight:700}.destination-host{font-size:13px;color:#64748b}';
function shell(title: string, head: string, body: string, mode = '') {
  return '<!doctype html>\n<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    escapeHtml(title) + '</title>' + head + '<link rel="stylesheet" href="/assets/site.css"></head><body data-mode="' + mode + '">' + body + '</body></html>\n';
}
export function baseFiles(): SiteFiles {
  return new Map([
    ['index.html', encode(shell('カード共有', '', '<main><h1>カード共有</h1><p>共有されたカードのURLを開いてください。</p></main>'))],
    ['404.html', encode(shell('ページが見つかりません', '', '<main><h1>ページが見つかりません</h1><p>URLを確認してください。</p></main>'))],
    ['assets/site.css', encode(PUBLIC_CSS)],
    ['_headers', encode("/*\n  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'\n  X-Content-Type-Options: nosniff\n  Cache-Control: no-cache, must-revalidate\n")],
  ]);
}
export function renderVersion(version: CardVersion, origin: string, stopped: boolean) {
  if (stopped) return shell('このリンクは終了しました', '<meta name="robots" content="noindex">', '<main><h1>このリンクは終了しました</h1><p>現在、このカードからリンク先へ進むことはできません。</p></main>');
  const c = version.content;
  const e = escapeHtml;
  const imageUrl = origin + '/assets/' + version.imageHash + '.jpg';
  const shareUrl = origin + '/' + version.code + '/';
  const head = [
    '<meta property="og:type" content="website">',
    '<meta property="og:title" content="' + e(c.title) + '">',
    '<meta property="og:description" content="' + e(c.description) + '">',
    '<meta property="og:image" content="' + e(imageUrl) + '">',
    '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">',
    '<meta property="og:url" content="' + e(shareUrl) + '">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="' + e(c.title) + '">',
    '<meta name="twitter:description" content="' + e(c.description) + '">',
    '<meta name="twitter:image" content="' + e(imageUrl) + '">',
    '<link rel="canonical" href="' + e(shareUrl) + '">',
  ].join('');
  const image = '<img src="/assets/' + version.imageHash + '.jpg" width="1200" height="630" alt="' + e(c.title) + '">';
  const body = '<main>' + (c.cushion ? '<a class="image-link" href="' + e(c.targetUrl) + '">' + image + '</a>' : image) +
    '<h1>' + e(c.title) + '</h1><p>' + e(c.description) + '</p><a class="cta" id="destination" href="' + e(c.targetUrl) + '">' +
    e(c.cushion ? c.cta : 'リンク先へ進む') + '</a><p class="destination-host">リンク先: ' + e(new URL(c.targetUrl).hostname) + '</p></main>' +
    (c.cushion ? '' : '<script src="/assets/redirect.js" defer></script>');
  return shell(c.title, head, body, c.cushion ? 'cushion' : 'direct');
}
export async function buildSite(library: Library, loadImage: (hash: string) => Promise<Uint8Array>): Promise<SiteFiles> {
  const files = baseFiles();
  for (const version of library.versions) {
    const stopped = Boolean(library.stops[version.code]);
    files.set(version.code + '/index.html', encode(renderVersion(version, library.origin, stopped)));
    if (!stopped) {
      const imagePath = 'assets/' + version.imageHash + '.jpg';
      if (!files.has(imagePath)) {
        const bytes = await loadImage(version.imageHash);
        if (digest(bytes) !== version.imageHash) throw new Error('公開画像の内容が保存記録と一致しません。');
        files.set(imagePath, bytes);
      }
      if (!version.content.cushion) files.set('assets/redirect.js', encode(REDIRECT_JS));
    }
  }
  validateSiteLimits(files);
  return files;
}
export function validateSiteLimits(files: SiteFiles) {
  if (files.size > 1000) throw new Error('書き出し上限の1,000ファイルを超えています。');
  let total = 0;
  for (const [path, bytes] of files) {
    if (bytes.byteLength > 25 * 1024 * 1024) throw new Error(path + ' が1ファイル25MiBの上限を超えています。');
    total += bytes.byteLength;
  }
  if (total > 256 * 1024 * 1024) throw new Error('安全に書き出せる総容量256MiBを超えています。');
}
