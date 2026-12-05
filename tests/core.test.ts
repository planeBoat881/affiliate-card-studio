import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, writeFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { Repository } from '../src/core/repository';
import { Studio } from '../src/core/studio';
import { baseFiles, digest, encode, REDIRECT_JS, validateSiteLimits } from '../src/core/site';
import { parseOrigin, validateTarget } from '../src/core/validation';
import { DEFAULT_CROP, latestVersion, statusFor } from '../src/shared/model';
import type { CardContent, Library } from '../src/shared/model';

let repo: Repository;
let studio: Studio;
let content: CardContent;
const target = 'https://merchant.example/offer?affiliate=example&sig=%2F%2b%2B+abc&n=1&n=2#invite%2F123';
const root = resolve('work/tests');
beforeEach(async () => {
  await mkdir(root, { recursive: true });
  repo = new Repository(await mkdtemp(join(root, 'case-')));
  await repo.initialize();
  const sourceHash = await repo.addSource(Buffer.from('source-image-fixture'));
  studio = new Studio(repo, { render: async (bytes, crop) => Buffer.from('rendered-jpeg-fixture:' + bytes.toString() + JSON.stringify(crop)) });
  content = { title: 'Test card', description: 'Description', targetUrl: target, sourceHash, crop: { ...DEFAULT_CROP }, cushion: false, cta: 'Open destination' };
  await studio.setOrigin('https://cards.example/');
});
afterEach(() => vi.restoreAllMocks());
async function save(input = content) {
  const state = await studio.saveDraft(input);
  return state.library.drafts.at(-1)!;
}
async function zipFiles(library: Library) {
  return unzipSync(await readFile(library.exports.at(-1)!.zipPath));
}
const text = (value: Uint8Array | undefined) => Buffer.from(value || []).toString('utf8');

describe('destination integrity', () => {
  it('preserves the original affiliate URL without parsing and reserializing', () => {
    expect(validateTarget('  ' + target + '  ', '')).toBe(target);
  });
  it.each([
    'http://merchant.example/', 'javascript:alert(1)', 'data:text/html,x',
    'https://user:password@merchant.example/', 'https://merchant.example/a b',
    'https://merchant.example/a\\b', 'https://cards.example/abcd1234/?url=https://elsewhere.example/',
    'https://cards.example/abcd1234/index.html', 'https://cards.example/%61bcd1234/',
  ])('rejects an unsafe or circular target: %s', value => {
    expect(() => validateTarget(value, 'https://cards.example')).toThrow();
  });
  it('accepts app invite HTTPS URLs unchanged', () => {
    expect(validateTarget('https://lite.tiktok.com/t/invite/?code=A%2BB#open', '')).toBe('https://lite.tiktok.com/t/invite/?code=A%2BB#open');
  });
  it.each(['https://cards.example/path', 'https://cards.example/?x=1', 'http://cards.example', 'https://u:p@cards.example'])('rejects an invalid publishing origin: %s', value => {
    expect(() => parseOrigin(value)).toThrow();
  });
});

describe('drafts and immutable editions', () => {
  it('only publishes selected drafts and reuses unchanged codes', async () => {
    const a = await save();
    await save({ ...content, title: 'Private draft', targetUrl: 'https://private.example/not-exported' });
    let state = await studio.exportSite([a.id]);
    expect(state.library.versions).toHaveLength(1);
    const version = state.library.versions[0]!;
    expect(version.code).toMatch(/^[a-z0-9]{8}$/);
    const files = await zipFiles(state.library);
    expect(text(files[version.code + '/index.html'])).toContain(target.replaceAll('&', '&amp;'));
    expect(text(files['assets/redirect.js'])).toBe(REDIRECT_JS);
    expect(Object.values(files).map(text).join('')).not.toContain('private.example');
    state = await studio.exportSite([a.id]);
    expect(state.library.versions).toHaveLength(1);
    expect(state.library.versions[0]!.code).toBe(version.code);
    expect(statusFor(state.library, version)).toBe('書き出し済み');
  });
  it('retains old pages and creates a fresh code for edits', async () => {
    const draft = await save();
    const first = await studio.exportSite([draft.id]);
    const before = first.library.versions[0]!;
    await studio.saveDraft({ ...draft, targetUrl: 'https://merchant.example/new?ref=another' });
    const next = await studio.exportSite([draft.id]);
    expect(next.library.versions).toHaveLength(2);
    const current = latestVersion(next.library, draft.id)!;
    expect(current.code).not.toBe(before.code);
    const files = await zipFiles(next.library);
    expect(text(files[before.code + '/index.html'])).toContain('affiliate=example');
    expect(text(files[current.code + '/index.html'])).toContain('ref=another');
    expect(next.library.versions[0]).toEqual(before);
  });
  it('escapes title, description, CTA and URL text in generated HTML', async () => {
    const draft = await save({ ...content, title: '<script>window.pwned=1</script>', description: '"><img src=x onerror=alert(1)>', cta: '<b>Go</b>', cushion: true, targetUrl: 'https://merchant.example/?q="><script>x</script>' });
    const state = await studio.exportSite([draft.id]);
    const html = text((await zipFiles(state.library))[state.library.versions[0]!.code + '/index.html']);
    expect(html).not.toContain('<script>window.pwned');
    expect(html).toContain('&lt;script&gt;window.pwned=1&lt;/script&gt;');
    expect(html).toContain('&lt;b&gt;Go&lt;/b&gt;');
    expect(html).not.toContain('/assets/redirect.js');
  });
  it('stops a specific old version without changing other editions', async () => {
    const draft = await save();
    let state = await studio.exportSite([draft.id]);
    const old = state.library.versions[0]!;
    await studio.saveDraft({ ...draft, title: 'Second edition' });
    state = await studio.exportSite([draft.id]);
    const next = state.library.versions[1]!;
    state = await studio.stopVersion(old.code);
    expect(statusFor(state.library, old)).toBe('停止反映待ち');
    state = await studio.exportSite([]);
    const files = await zipFiles(state.library);
    const stoppedHtml = text(files[old.code + '/index.html']);
    expect(stoppedHtml).not.toMatch(/<a\s|<script|merchant\.example/);
    expect(stoppedHtml).toContain('このリンクは終了しました');
    expect(text(files[next.code + '/index.html'])).toContain('merchant.example');
  });
  it('does not delete issued cards or change their publishing origin', async () => {
    const draft = await save();
    await studio.exportSite([draft.id]);
    await expect(studio.deleteDraft(draft.id)).rejects.toThrow('削除できません');
    await expect(studio.setOrigin('https://other.example')).rejects.toThrow('変更できません');
  });
  it('duplicates and deletes an unissued draft while retaining its source', async () => {
    const draft = await save();
    let state = await studio.duplicateDraft(draft.id);
    expect(state.library.drafts).toHaveLength(2);
    const copy = state.library.drafts[1]!;
    expect(copy.sourceHash).toBe(draft.sourceHash);
    expect(copy.id).not.toBe(draft.id);
    state = await studio.deleteDraft(copy.id);
    expect(state.library.drafts).toHaveLength(1);
  });
  it('serializes concurrent mutations without losing a saved card', async () => {
    await Promise.all([studio.saveDraft(content), studio.saveDraft({ ...content, title: 'Other' })]);
    expect((await studio.state()).library.drafts).toHaveLength(2);
  });
});

describe('export failure and recovery', () => {
  it('generates a bootstrap ZIP without issuing a URL', async () => {
    const state = await studio.exportBootstrap();
    expect(state.library.versions).toHaveLength(0);
    const files = await zipFiles(state.library);
    expect(files['index.html']).toBeDefined();
    expect(files['404.html']).toBeDefined();
    expect(text(files['index.html'])).not.toMatch(/<a\s/);
  });
  it('rejects file count and per-file size limits before ZIP creation', () => {
    expect(() => validateSiteLimits(new Map(Array.from({ length: 1001 }, (_, index) => [String(index), encode('x')])))).toThrow('1,000');
    expect(() => validateSiteLimits(new Map([['large.jpg', new Uint8Array(25 * 1024 * 1024 + 1)]]))).toThrow('25MiB');
  });
  it('preserves the previous library and ZIP if writing a new ZIP fails', async () => {
    const draft = await save();
    const state = await studio.exportSite([draft.id]);
    const oldZip = await readFile(state.library.exports[0]!.zipPath);
    await studio.saveDraft({ ...draft, title: 'Changed draft' });
    vi.spyOn(repo, 'writeExport').mockRejectedValueOnce(new Error('simulated disk full'));
    await expect(studio.exportSite([draft.id])).rejects.toThrow('disk full');
    const actual = (await studio.state()).library;
    expect(actual.versions).toEqual(state.library.versions);
    expect(actual.exports).toEqual(state.library.exports);
    expect(await readFile(state.library.exports[0]!.zipPath)).toEqual(oldZip);
  });
  it('recovers a corrupted primary from a validated backup and retains the broken file', async () => {
    await save();
    await studio.setOrigin('https://cards.example');
    await writeFile(join(repo.dataDirectory, 'library.json'), '{broken');
    const reopened = new Repository(repo.root);
    await reopened.initialize();
    expect(reopened.notice).toContain('復元');
    expect((await reopened.read()).drafts).toHaveLength(1);
  });
  it('reports missing or corrupted source images without recording an export', async () => {
    const draft = await save();
    await writeFile(join(repo.dataDirectory, 'source', content.sourceHash + '.png'), 'tampered');
    await expect(studio.exportSite([draft.id])).rejects.toThrow('一致しません');
    expect((await studio.state()).library.exports).toHaveLength(0);
  });
  it('does not reuse reserved codes after a failed ZIP write', async () => {
    const draft = await save();
    vi.spyOn(repo, 'writeExport').mockRejectedValueOnce(new Error('disk full'));
    await expect(studio.exportSite([draft.id])).rejects.toThrow('disk full');
    const reserved = (await readFile(join(repo.dataDirectory, 'issued-codes.txt'), 'utf8')).trim();
    expect(reserved).toMatch(/^[a-z0-9]{8}$/);
    const state = await studio.exportSite([draft.id]);
    expect(state.library.versions[0]!.code).not.toBe(reserved);
  });
  it('does not report an export if its metadata commit fails', async () => {
    const draft = await save();
    vi.spyOn(repo, 'save').mockRejectedValueOnce(new Error('metadata disk failure'));
    await expect(studio.exportSite([draft.id])).rejects.toThrow('metadata disk failure');
    const state = await studio.state();
    expect(state.library.exports).toHaveLength(0);
    expect(state.library.versions).toHaveLength(0);
  });
  it('recovers a missing primary from its backup without resetting the library', async () => {
    await save();
    await studio.setOrigin('https://cards.example');
    await unlink(join(repo.dataDirectory, 'library.json'));
    const reopened = new Repository(repo.root);
    await reopened.initialize();
    expect((await reopened.read()).drafts).toHaveLength(1);
    expect(reopened.notice).toContain('復元');
  });
  it('refuses an empty reset when issued-code history survives but both JSON files are missing', async () => {
    const draft = await save();
    await studio.exportSite([draft.id]);
    const issued = await readFile(join(repo.dataDirectory, 'issued-codes.txt'), 'utf8');
    await unlink(join(repo.dataDirectory, 'library.json'));
    await unlink(join(repo.dataDirectory, 'library.json.backup'));
    await expect(new Repository(repo.root).initialize()).rejects.toThrow('発行台帳');
    expect(await readFile(join(repo.dataDirectory, 'issued-codes.txt'), 'utf8')).toBe(issued);
  });
});

describe('library records stay consistent', () => {
  it('does not trust a status flag inconsistent with check items', async () => {
    const data = JSON.parse(await readFile(join(repo.dataDirectory, 'library.json'), 'utf8')) as Library;
    data.checks.push({ id: '00000000-0000-0000-0000-000000000000', exportId: '00000000-0000-0000-0000-000000000000', checkedAt: new Date().toISOString(), ok: true, items: [{ path: '/', ok: false, message: 'failure' }] });
    await expect(repo.save(data)).rejects.toThrow();
  });
  it('has no destination lookup from the shared query or hash', () => {
    expect(REDIRECT_JS).not.toMatch(/location\.search|location\.hash|URLSearchParams|fetch/);
    expect(digest(baseFiles().get('index.html')!)).toHaveLength(64);
  });
});
