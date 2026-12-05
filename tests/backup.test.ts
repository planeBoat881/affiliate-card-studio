import { beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { Repository } from '../src/core/repository';
import { Studio } from '../src/core/studio';
import { normalizeOriginInput } from '../src/core/validation';
import { DEFAULT_CROP, nextStep } from '../src/shared/model';
import type { CardContent, Library } from '../src/shared/model';

let repo: Repository;
let studio: Studio;
let content: CardContent;
const root = resolve('work/tests');
const empty = (): Library => ({ schemaVersion: 1, origin: '', drafts: [], versions: [], stops: {}, exports: [], checks: [] });
beforeEach(async () => {
  await mkdir(root, { recursive: true });
  repo = new Repository(await mkdtemp(join(root, 'backup-')));
  await repo.initialize();
  const sourceHash = await repo.addSource(Buffer.from('source-image-fixture'));
  studio = new Studio(repo, { render: async bytes => Buffer.from('rendered:' + bytes.toString()) });
  content = { title: 'Backup card', description: '', targetUrl: 'https://merchant.example/offer?a=1', sourceHash, crop: { ...DEFAULT_CROP }, cushion: false, cta: 'Open' };
});
const ledger = async () => (await readFile(join(repo.dataDirectory, 'issued-codes.txt'), 'utf8')).split('\n').filter(Boolean);

describe('next step guide', () => {
  it('walks a new user from the first ZIP to an exported site', async () => {
    expect(nextStep(empty())).toBe('bootstrap');
    let state = await studio.exportBootstrap();
    expect(nextStep(state.library)).toBe('origin');
    state = await studio.setOrigin('https://cards.example');
    expect(nextStep(state.library)).toBe('firstCard');
    state = await studio.saveDraft(content);
    expect(nextStep(state.library)).toBe('export');
    state = await studio.exportSite([state.library.drafts[0]!.id]);
    expect(nextStep(state.library)).toBe('ready');
  });
  it('asks for a new export after a published URL is stopped', async () => {
    await studio.setOrigin('https://cards.example');
    let state = await studio.saveDraft(content);
    state = await studio.exportSite([state.library.drafts[0]!.id]);
    state = await studio.stopVersion(state.library.versions[0]!.code);
    expect(nextStep(state.library)).toBe('export');
  });
  it('skips the bootstrap step when a site URL is already registered', () => {
    expect(nextStep({ ...empty(), origin: 'https://cards.example' })).toBe('firstCard');
  });
});

describe('publishing origin input', () => {
  it('reduces a pasted page URL to its origin', () => {
    expect(normalizeOriginInput('  https://cards.example/abcd1234/?x=1#top ')).toBe('https://cards.example');
  });
  it.each(['http://cards.example/a', 'https://u:p@cards.example/a', 'not a url', ''])('still rejects %s', value => {
    expect(() => normalizeOriginInput(value)).toThrow();
  });
});

describe('backup and restore', () => {
  async function published() {
    await studio.setOrigin('https://cards.example');
    const state = await studio.saveDraft(content);
    return studio.exportSite([state.library.drafts[0]!.id]);
  }
  it('creates a verified backup automatically after every site export', async () => {
    const state = await published();
    const backups = await studio.listBackups();
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({ reason: 'export', drafts: 1, versions: 1, valid: true });
    const files = unzipSync(await readFile(join(repo.backupDirectory, backups[0]!.name)));
    expect(Object.keys(files).sort()).toEqual(expect.arrayContaining(['manifest.json', 'data/library.json', 'data/issued-codes.txt', 'data/source/' + content.sourceHash + '.png']));
    expect(JSON.parse(Buffer.from(files['data/library.json']!).toString()).versions[0].code).toBe(state.library.versions[0]!.code);
  });
  it('restores an earlier state and keeps every issued code in the ledger', async () => {
    const first = await published();
    const backup = (await studio.listBackups())[0]!;
    const second = await studio.saveDraft({ ...content, title: 'Later card', targetUrl: 'https://merchant.example/later' });
    const later = await studio.exportSite([second.library.drafts[1]!.id]);
    const laterCode = later.library.versions[1]!.code;
    const restored = await studio.restoreBackup(backup.name);
    expect(restored.library.drafts.map(d => d.title)).toEqual(['Backup card']);
    expect(restored.library.versions.map(v => v.code)).toEqual([first.library.versions[0]!.code]);
    expect(await ledger()).toEqual(expect.arrayContaining([first.library.versions[0]!.code, laterCode]));
    expect((await studio.listBackups()).some(b => b.reason === 'pre-restore' && b.drafts === 2)).toBe(true);
    const reopened = new Repository(repo.root);
    await reopened.initialize();
    expect((await reopened.read()).drafts).toHaveLength(1);
    const again = await studio.saveDraft({ ...content, title: 'After restore', targetUrl: 'https://merchant.example/after' });
    const next = await studio.exportSite([again.library.drafts[1]!.id]);
    expect(next.library.versions[1]!.code).not.toBe(laterCode);
  });
  it('rejects a backup whose content does not match its manifest and leaves data untouched', async () => {
    await published();
    const backup = (await studio.listBackups())[0]!;
    const path = join(repo.backupDirectory, backup.name);
    const files = unzipSync(await readFile(path));
    files['data/library.json'] = Buffer.from(JSON.stringify(empty()));
    await writeFile(path, zipSync(files));
    const before = await readFile(join(repo.dataDirectory, 'library.json'), 'utf8');
    await expect(studio.restoreBackup(backup.name)).rejects.toThrow();
    expect(await readFile(join(repo.dataDirectory, 'library.json'), 'utf8')).toBe(before);
    expect((await studio.listBackups()).find(b => b.name === backup.name)?.valid).toBe(false);
  });
  it.each(['../library.json', 'acs-backup-x.zip', 'C:\\x.zip', ''])('rejects an unsafe backup name: %s', async name => {
    await expect(studio.restoreBackup(name)).rejects.toThrow();
  });
  it('rejects archives that carry unexpected paths', async () => {
    await published();
    const backup = (await studio.listBackups())[0]!;
    const path = join(repo.backupDirectory, backup.name);
    const files = unzipSync(await readFile(path));
    files['data/../evil.txt'] = Buffer.from('x');
    await writeFile(path, zipSync(files));
    await expect(studio.restoreBackup(backup.name)).rejects.toThrow();
    expect(await readdir(repo.root)).not.toContain('evil.txt');
  });
  it('creates a manual backup on request', async () => {
    await studio.createBackup();
    expect((await studio.listBackups()).map(b => b.reason)).toEqual(['manual']);
  });
});
