import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { cropRect, DEFAULT_CROP, latestVersion, nextStep, statusFor } from '../shared/model';
import type { AppState, BackupInfo, CardContent, Crop, Draft, GuideStage, Library } from '../shared/model';

const api = window.studio;
type View = 'cards' | 'publish' | 'settings';
const emptyContent = (): CardContent => ({
  title: '', description: '', targetUrl: '', sourceHash: '',
  crop: { ...DEFAULT_CROP }, cushion: false, cta: 'リンク先へ進む',
});
const formatDate = (value?: string) => value ? new Date(value).toLocaleString('ja-JP') : '未確認';
const shareUrl = (library: Library, code: string) => library.origin + '/' + code + '/';
const STAGES: GuideStage[] = ['bootstrap', 'origin', 'firstCard', 'export', 'ready'];
const GUIDE: Record<GuideStage, { title: string; body: string }> = {
  bootstrap: { title: '公開先を作るためのZIPを書き出します', body: 'カードがなくても作れます。書き出したZIPを、ご自身の静的サイト公開先へ手動でアップロードしてください。' },
  origin: { title: 'ZIPをアップロードし、発行されたURLを登録します', body: 'アップロード先で発行された https:// のサイトURLを設定画面に貼り付けてください。ページのURLを貼った場合はドメイン部分だけを登録します。' },
  firstCard: { title: '最初のカードを作ります', body: '画像・タイトル・リンク先URLを入力して下書きを保存します。保存だけでは公開されません。' },
  export: { title: 'カード入りのZIPを書き出します', body: '書き出すカードを選ぶと短縮URLが発行されます。停止したURLがある場合も、ここで書き出すと終了ページに差し替わります。' },
  ready: { title: 'ZIPを書き出しました', body: '短縮URLをコピーできます。書き出したZIPは、ご自身で公開先へアップロードしてください。' },
};
const formatBytes = (bytes: number) => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';
const BACKUP_REASON: Record<BackupInfo['reason'], string> = { manual: '手動', export: '書き出し時', 'pre-restore': '復元の直前' };
function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, string> = {
    cards: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v7H3zM14 15h7v7h-7z',
    publish: 'M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6',
    settings: 'M4 7h16M4 17h16M8 4v6m8 4v6',
    plus: 'M12 5v14M5 12h14',
    arrow: 'M5 12h14m-6-6 6 6-6 6',
    image: 'M3 3h18v18H3zM3 16l5-5 5 5 3-3 5 5M16 7h.01',
    link: 'm10 13 4-4m-6 7-2 2a4 4 0 0 1-6-6l4-4m6-2 2-2a4 4 0 0 1 6 6l-4 4',
    search: 'm16 16 5 5M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16',
    folder: 'M3 6h7l2 3h9v12H3z',
    check: 'm5 12 4 4L20 5',
    close: 'm6 6 12 12M6 18 18 6',
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] || paths.cards} /></svg>;
}
function CropCanvas({ sourceHash, crop, large = false }: { sourceHash: string; crop: Crop; large?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setSource(''); setError('');
    if (sourceHash) api.readImage(sourceHash, 'source').then(value => { if (active) setSource(value); }).catch(error => { if (active) setError(String(error)); });
    return () => { active = false; };
  }, [sourceHash]);
  useEffect(() => {
    let active = true;
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    context.fillStyle = '#edf1f9'; context.fillRect(0, 0, canvas.width, canvas.height);
    if (!source) return;
    const image = new Image();
    image.onload = () => {
      if (!active) return;
      const rect = cropRect(image.naturalWidth, image.naturalHeight, crop);
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height);
    };
    image.onerror = () => { if (active) setError('画像を表示できません。'); };
    image.src = source;
    return () => { active = false; };
  }, [source, crop]);
  return <div className="canvas-wrap">{sourceHash ? <canvas ref={ref} width={large ? 1200 : 480} height={large ? 630 : 252} role="img" aria-label="カード画像の切り抜きプレビュー" /> : <div className="image-placeholder"><Icon name="image" size={38} /><span>カードに使う画像を選択</span></div>}{error && <span className="field-error">{error}</span>}</div>;
}
function Editor({ draft, origin, busy, onSave, onClose }: {
  draft: Draft | null; origin: string; busy: boolean;
  onSave: (value: CardContent & { id?: string }) => Promise<boolean>; onClose: () => void;
}) {
  const [content, setContent] = useState<CardContent>(draft || emptyContent);
  const [imageBusy, setImageBusy] = useState(false);
  const [error, setError] = useState('');
  const set = <K extends keyof CardContent>(key: K, value: CardContent[K]) => setContent(previous => ({ ...previous, [key]: value }));
  async function chooseImage() {
    setImageBusy(true); setError('');
    try {
      const image = await api.importImage();
      if (image) setContent(previous => ({ ...previous, sourceHash: image.sourceHash, crop: { ...DEFAULT_CROP } }));
    } catch (error) { setError(String(error)); }
    finally { setImageBusy(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!content.sourceHash) { setError('カード画像を選択してください。'); return; }
    if (await onSave({ ...content, ...(draft ? { id: draft.id } : {}) })) onClose();
  }
  return <section className="editor-screen">
    <div className="section-heading"><div><p className="eyebrow">CARD EDITOR</p><h1>{draft ? 'カードを編集' : '新しいカード'}</h1></div><button className="button secondary" onClick={onClose} disabled={busy}>一覧に戻る</button></div>
    <form onSubmit={submit} className="editor-layout">
      <div className="panel editor-form">
        <div className="panel-heading"><span className="step-number">1</span><h2>画像と基本情報</h2></div>
        <fieldset disabled={busy || imageBusy}>
          <button type="button" className="button secondary image-picker" onClick={chooseImage}><Icon name="image" />{imageBusy ? '画像を読み込み中…' : '画像を選択'}</button>
          <p className="hint">JPG・PNG・WebP ／ 1200 × 630pxに切り抜いて書き出します</p>
          {content.sourceHash && <div className="crop-controls">{(['x', 'y', 'zoom'] as const).map(key => <label key={key}>{key === 'x' ? '左右の位置' : key === 'y' ? '上下の位置' : '拡大'}<input aria-label={key === 'x' ? '左右の位置' : key === 'y' ? '上下の位置' : '拡大'} type="range" min={key === 'zoom' ? 1 : 0} max={key === 'zoom' ? 4 : 1} step="0.01" value={content.crop[key]} onChange={event => set('crop', { ...content.crop, [key]: Number(event.target.value) })} /></label>)}</div>}
          <label className="field">タイトル <span className="required">必須</span><input value={content.title} maxLength={70} required placeholder="カードの内容が伝わるタイトル" onChange={event => set('title', event.target.value)} /></label>
          <label className="field">説明文 <span className="optional">任意</span><textarea value={content.description} maxLength={200} rows={3} placeholder="補足したい内容を入力" onChange={event => set('description', event.target.value)} /></label>
          <label className="field">リンク先URL <span className="required">必須</span><input type="url" value={content.targetUrl} required placeholder="https://" spellCheck={false} onChange={event => set('targetUrl', event.target.value)} /></label>
          <p className="hint">入力したURLの紹介パラメーターを保持します。プレビューからはアクセスしません。</p>
          <div className="divider" />
          <div className="panel-heading"><span className="step-number">2</span><h2>開いたあとの動作</h2></div>
          <label className="toggle-row"><input type="checkbox" checked={content.cushion} onChange={event => set('cushion', event.target.checked)} /><span><strong>クッションページを表示する</strong><small>{content.cushion ? '画像・ボタンを押すとリンク先へ進みます' : '標準：共有URLを開くとすぐリンク先へ進みます'}</small></span></label>
          {content.cushion && <label className="field">ボタンの案内文<input value={content.cta} maxLength={60} required onChange={event => set('cta', event.target.value)} /></label>}
          {error && <p className="error-box" role="alert">{error}</p>}
          <button className="button primary full" type="submit"><Icon name="check" />下書きを保存</button>
          <p className="hint">保存だけでは公開されません。書き出し画面で短縮URLを発行します。</p>
        </fieldset>
      </div>
      <aside className="preview-column">
        <div className="preview-label"><span className="live-dot" />カードの表示見本</div>
        <div className="card-preview">
          <CropCanvas sourceHash={content.sourceHash} crop={content.crop} large />
          <div className="preview-copy"><span className="preview-domain">{origin ? new URL(origin).hostname : '公開先URLは設定後に表示'}</span><h3>{content.title || 'カードのタイトル'}</h3><p>{content.description || '説明文がここに表示されます'}</p></div>
        </div>
        <div className="preview-note"><Icon name="link" /><p>{content.cushion ? 'クッションページから指定URLへ進みます。' : '共有URLから指定URLへ自動で進みます。'}<br />Xでの表示は、公開後に実際の投稿で確認してください。</p></div>
        {draft && <div className="info-box">書き出し後に内容を変更すると、新しい短縮URLを発行します。以前のURLは保持します。</div>}
      </aside>
    </form>
  </section>;
}
export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [view, setView] = useState<View>('cards');
  const [editing, setEditing] = useState<Draft | null | undefined>(undefined);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [stopCode, setStopCode] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const running = useRef(false);
  useEffect(() => { api.getState().then(setState).catch(error => setError(String(error))); }, []);
  async function perform(action: () => Promise<AppState>, label: string, success = '') {
    if (running.current) return;
    running.current = true; setBusy(label); setError(''); setToast('');
    try { const next = await action(); setState(next); setToast(success); return next; }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); return undefined; }
    finally { running.current = false; setBusy(''); }
  }
  async function copy(text: string) {
    try { await api.copyText(text); setToast('共有URLをコピーしました。'); } catch (error) { setError(String(error)); }
  }
  if (!state) return <div className="loading"><div className="brand-mark">ac</div><h1>Affiliate Card Studio</h1><p>{error || 'ローカルデータを読み込んでいます…'}</p></div>;
  const library = state.library;
  const latestExport = library.exports.at(-1);
  const latestSite = library.exports.findLast(e => e.kind === 'site');
  const issuedCount = library.versions.length;
  const drafts = library.drafts.filter(d => (d.title + ' ' + d.targetUrl).toLowerCase().includes(search.toLowerCase()));
  const selectedDrafts = library.drafts.filter(d => selected.includes(d.id));
  const stage = nextStep(library);
  const stageIndex = STAGES.indexOf(stage);
  const external = (action: Promise<void>) => { action.catch(error => setError(error instanceof Error ? error.message : String(error))); };
  const bootstrap = () => perform(() => api.exportBootstrap(), '公開先作成用ZIPを書き出し中…', '公開先作成用ZIPを保存しました。保存フォルダーからアップロードしてください。');
  function navigate(next: View) { setView(next); setEditing(undefined); setHistoryId(null); }
  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">ac</div><div>Affiliate Card<span>STUDIO</span></div></div>
      <p className="nav-caption">WORKSPACE</p>
      <nav aria-label="メインメニュー">{([
        ['cards', 'カード管理', 'cards'], ['publish', '書き出し', 'publish'], ['settings', '設定・公開手順', 'settings'],
      ] as const).map(([key, label, icon]) => <button key={key} className={'nav-item ' + (view === key ? 'active' : '')} disabled={Boolean(busy)} onClick={() => navigate(key)}><Icon name={icon} />{label}</button>)}</nav>
      <div className="sidebar-bottom"><span className="local-label"><span className="live-dot" />LOCAL WORKSPACE</span><p>データはこのPCに保存</p><small>Affiliate Card Studio · v0.2.0</small></div>
    </aside>
    <main className="main-content">
      <header className="topbar"><span>{view === 'cards' ? 'ワークスペース / カード' : view === 'publish' ? 'ワークスペース / 書き出し' : 'ワークスペース / 設定'}</span><span className="quiet-badge"><span className="live-dot" />個人用</span></header>
      <div className="page-content">
        {state.notice && <div className="error-box" role="alert">{state.notice}</div>}
        {error && <div className="error-box" role="alert">{error}<button className="text-button" onClick={() => setError('')}>閉じる</button></div>}
        {(busy || toast) && <div className={'message ' + (busy ? 'working' : '')} role="status">{busy || toast}</div>}
        {editing === undefined && <section className={'guide ' + (stage === 'ready' ? 'done' : '')} aria-label="次にやること">
          <ol className="guide-track" aria-hidden="true">{STAGES.map((key, index) => <li key={key} className={index < stageIndex || stage === 'ready' ? 'past' : index === stageIndex ? 'now' : ''} />)}</ol>
          <div className="guide-copy"><p className="eyebrow">{stage === 'ready' ? 'READY' : 'NEXT STEP ' + (stageIndex + 1) + ' / ' + (STAGES.length - 1)}</p><h2>{GUIDE[stage].title}</h2><p>{GUIDE[stage].body}</p></div>
          <div className="guide-actions">
            {stage === 'bootstrap' && <button className="button primary" disabled={Boolean(busy)} onClick={bootstrap}>公開先作成用ZIPを書き出す</button>}
            {(stage === 'origin' || stage === 'ready') && <button className="button secondary" disabled={Boolean(busy)} onClick={() => external(api.revealLatestExport())}><Icon name="folder" size={17} />ZIPの場所を開く</button>}
            {stage === 'origin' && <button className="button primary" disabled={Boolean(busy)} onClick={() => navigate('settings')}>公開先URLを登録する</button>}
            {stage === 'firstCard' && <button className="button primary" disabled={Boolean(busy)} onClick={() => { navigate('cards'); setEditing(null); }}><Icon name="plus" size={17} />カードを作成</button>}
            {stage === 'export' && <button className="button primary" disabled={Boolean(busy)} onClick={() => navigate('publish')}>書き出し画面へ</button>}
          </div>
        </section>}
        {view === 'cards' && editing !== undefined ? <Editor key={editing?.id || 'new'} draft={editing} origin={library.origin} busy={Boolean(busy)} onClose={() => setEditing(undefined)} onSave={async input => {
          const next = await perform(() => api.saveDraft(input), '下書きを保存中…', '下書きを保存しました。');
          if (next) { const id = input.id || next.library.drafts.at(-1)!.id; setSelected(previous => [...new Set([...previous, id])]); }
          return Boolean(next);
        }} /> : view === 'cards' ? <>
          <div className="section-heading"><div><p className="eyebrow">YOUR LINK COLLECTION</p><h1>カード管理</h1><p className="subheading">画像とリンクをまとめて、あなた専用の共有カードに。</p></div><button className="button primary" onClick={() => setEditing(null)} disabled={Boolean(busy)}><Icon name="plus" />新しいカード</button></div>
          <div className="stats-grid">
            <div className="stat"><span>保存したカード</span><strong>{library.drafts.length}<small>枚</small></strong></div>
            <div className="stat"><span>発行した共有URL</span><strong>{issuedCount}<small>件</small></strong></div>
            <div className="stat"><span>最新のZIP</span><strong className="stat-text">{latestSite ? '書き出し済み' : '未書き出し'}</strong><small>{latestSite ? formatDate(latestSite.createdAt) : 'カードを選んで書き出します'}</small></div>
          </div>
          <div className="list-toolbar"><label className="search"><Icon name="search" /><input aria-label="カードを検索" placeholder="タイトル・リンク先で検索" value={search} onChange={event => setSearch(event.target.value)} /></label><button className="button secondary" disabled={Boolean(busy)} onClick={() => navigate('publish')}>選択した {selected.length} 枚を書き出す<Icon name="arrow" size={17} /></button></div>
          {!drafts.length ? <div className="empty-state"><div className="empty-art"><Icon name="image" size={48} /></div><h2>{library.drafts.length ? '該当するカードがありません' : '最初のカードを作りましょう'}</h2><p>画像・タイトル・リンク先URLを登録すると、<br />あなたのリンクだけを使う共有カードを作れます。</p>{!library.drafts.length && <button className="button primary" onClick={() => setEditing(null)}><Icon name="plus" />カードを作成</button>}</div> : <div className="card-grid">{drafts.map(draft => {
            const version = latestVersion(library, draft.id);
            return <article className="library-card" key={draft.id}>
              <div className="card-image"><CropCanvas sourceHash={draft.sourceHash} crop={draft.crop} /><label className="select-card"><input type="checkbox" aria-label={draft.title + ' を書き出し対象にする'} checked={selected.includes(draft.id)} disabled={Boolean(busy)} onChange={event => setSelected(previous => event.target.checked ? [...previous, draft.id] : previous.filter(id => id !== draft.id))} /></label><span className="mode-badge">{draft.cushion ? 'クッションあり' : '即時遷移'}</span></div>
              <div className="card-details"><span className={'status-badge ' + (version && !library.stops[version.code] ? 'blue' : '')}>{statusFor(library, version)}</span><h2>{draft.title}</h2><p className="target-host">{new URL(draft.targetUrl).hostname}</p>
                {version ? <div className="share-row"><span>{shareUrl(library, version.code)}</span><button aria-label={draft.title + ' のURLをコピー'} onClick={() => copy(shareUrl(library, version.code))}>コピー</button></div> : <div className="unissued">短縮URLは書き出し時に発行されます</div>}
                <div className="card-actions"><button onClick={() => setEditing(draft)} disabled={Boolean(busy)}>編集</button><button onClick={() => perform(() => api.duplicateDraft(draft.id), '複製中…', 'カードを複製しました。')} disabled={Boolean(busy)}>複製</button>{version ? <button onClick={() => setHistoryId(historyId === draft.id ? null : draft.id)}>旧版・停止</button> : <button disabled={Boolean(busy)} onClick={async () => { const next = await perform(() => api.deleteDraft(draft.id), '削除中…', '未発行の下書きを削除しました。'); if (next) setSelected(previous => previous.filter(id => id !== draft.id)); }}>下書きを削除</button>}</div>
              </div>
            </article>;
          })}</div>}
          {historyId && <section className="panel history"><div className="panel-heading"><h2>発行したURL・旧版</h2><button className="text-button" onClick={() => { setHistoryId(null); setStopCode(null); }}>閉じる</button></div><p className="hint">停止はURLごとに行います。終了ページを書き出し、公開先へ再アップロードしてください。</p>{library.versions.filter(v => v.cardId === historyId).toReversed().map(version => <div className="version-row" key={version.id}><div><strong>{version.content.title}</strong><code>{shareUrl(library, version.code)}</code><small>{statusFor(library, version)} · {formatDate(version.createdAt)}</small></div><button className="button secondary small" onClick={() => copy(shareUrl(library, version.code))}>コピー</button>{!library.stops[version.code] && <button className="button danger small" disabled={Boolean(busy)} onClick={() => setStopCode(version.code)}>停止する</button>}</div>)}{stopCode && <div className="stop-confirm"><p><strong>{shareUrl(library, stopCode)}</strong> を停止対象にします。次のZIPをアップロードするまでは公開先に反映されません。</p><button className="button danger" disabled={Boolean(busy)} onClick={async () => { if (await perform(() => api.stopVersion(stopCode), '停止記録を保存中…', '停止を記録しました。ZIPを再書き出ししてアップロードしてください。')) setStopCode(null); }}>このURLの停止を確定</button><button className="button secondary" onClick={() => setStopCode(null)}>キャンセル</button></div>}</section>}
        </> : view === 'publish' ? <>
          <div className="section-heading"><div><p className="eyebrow">EXPORT</p><h1>書き出し</h1><p className="subheading">カード入りの静的サイトZIPを書き出します。公開先へのアップロードは手動です。</p></div></div>
          <div className="publish-grid"><section className="panel"><div className="panel-heading"><span className="step-number">1</span><h2>公開用ZIPを書き出す</h2></div><p className="hint">選択した下書きと、発行済みのすべての旧版・停止ページをまとめます。</p>
            <div className="selected-list">{library.drafts.length ? library.drafts.map(draft => <label className="selected-row" key={draft.id}><input type="checkbox" checked={selected.includes(draft.id)} disabled={Boolean(busy)} onChange={event => setSelected(previous => event.target.checked ? [...previous, draft.id] : previous.filter(id => id !== draft.id))} /><span>{draft.title}</span></label>) : <p>カード管理からカードを作成してください。</p>}</div>
            <div className="export-summary"><span>新しく確定する下書き</span><strong>{selectedDrafts.length} 枚</strong></div>
            <p className="hint">内容が同じなら既存のURLを維持します。発行済み {library.versions.length} 件は選択に関係なく収録します。</p>
            {!library.origin && <div className="info-box">設定画面で公開先URLを登録してください。</div>}
            <button className="button primary full" disabled={Boolean(busy) || !library.origin || (!selected.length && !library.versions.length)} onClick={() => perform(() => api.exportSite(selected), '画像を加工してZIPを書き出し中…', 'ZIPを保存しました。公開先へ手動アップロードしてください。')}><Icon name="publish" />公開用ZIPを書き出す</button>
          </section><section className="panel"><div className="panel-heading"><span className="step-number">2</span><h2>ZIPの保存場所</h2></div><p className="hint">ご自身で同じ公開先へZIPをアップロードします。アプリから自動公開や外部への確認アクセスは行いません。</p>
            <div className="origin-box"><span>公開先</span><strong>{library.origin || '未設定'}</strong></div>
            {latestExport && <div className="last-export"><span className="eyebrow">LAST EXPORT</span><strong>{latestExport.kind === 'bootstrap' ? '公開先作成用ZIP' : 'カード入りZIP'}</strong><small>{formatDate(latestExport.createdAt)} · {latestExport.files.length} ファイル</small><code>{latestExport.zipPath}</code></div>}
            <button className="button secondary full" disabled={Boolean(busy)} onClick={() => api.openFolder('exports').catch(error => setError(String(error)))}><Icon name="folder" />ZIPの保存フォルダーを開く</button>
          </section></div>
        </> : <Settings state={state} busy={Boolean(busy)} perform={perform} onError={setError} onNotice={setToast} />}
      </div>
      <footer>リンク先の固定をアプリで管理します。Xのカード表示・実端末でのアプリ起動は別途確認が必要です。</footer>
    </main>
  </div>;
}
function Settings({ state, busy, perform, onError, onNotice }: {
  state: AppState; busy: boolean;
  perform: (action: () => Promise<AppState>, label: string, success?: string) => Promise<AppState | undefined>;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const [origin, setOrigin] = useState(state.library.origin);
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [restoreName, setRestoreName] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const fail = (error: unknown) => onError(error instanceof Error ? error.message : String(error));
  const refreshBackups = () => { api.listBackups().then(setBackups).catch(fail); };
  const exportCount = state.library.exports.length;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when a new export may have added a generation
  useEffect(refreshBackups, [exportCount]);
  useEffect(() => { setOrigin(state.library.origin); }, [state.library.origin]);
  async function backupNow() {
    setWorking(true);
    try { setBackups(await api.createBackup()); onNotice('バックアップを作成しました。'); }
    catch (error) { fail(error); }
    finally { setWorking(false); }
  }
  async function restore(name: string) {
    const next = await perform(() => api.restoreBackup(name), 'バックアップから復元中…', '復元しました。復元前のデータは「復元の直前」として残しています。');
    if (next) { setRestoreName(null); refreshBackups(); }
  }
  return <>
    <div className="section-heading"><div><p className="eyebrow">SETUP</p><h1>設定・公開手順</h1><p className="subheading">公開先を1つ設定すれば、あとはZIPを更新して運用できます。</p></div></div>
    <div className="publish-grid"><section className="panel"><h2>公開先URL</h2><form onSubmit={event => { event.preventDefault(); void perform(() => api.setOrigin(origin), '公開先を保存中…', '公開先URLを保存しました。'); }}><label className="field">HTTPSの公開ドメイン<input aria-label="公開先URL" type="url" required placeholder="https://" value={origin} disabled={busy || state.library.versions.length > 0} onChange={event => setOrigin(event.target.value)} /></label><p className="hint">HTTPSの公開サイトURLを貼り付けます。ページのURLを貼った場合はドメイン部分だけを登録します。カード発行後は公開先を固定します。</p>{state.library.origin && <div className="origin-box"><span>登録済み</span><strong>{state.library.origin}</strong></div>}<button className="button primary" disabled={busy || state.library.versions.length > 0}>公開先を保存</button></form></section>
    <section className="panel"><h2>このPCの保存先</h2><label className="field">管理データ<code className="path-box">{state.dataDirectory}</code></label><label className="field">公開用ZIP<code className="path-box">{state.exportDirectory}</code></label><button className="button secondary" onClick={() => api.openFolder('data').catch(error => onError(String(error)))}><Icon name="folder" />データフォルダーを開く</button><p className="hint">下の「バックアップ」で、画像・履歴・発行コードの台帳をまとめて1つのZIPに退避できます。</p></section></div>
    <section className="panel backups"><div className="panel-heading"><h2>バックアップ</h2><div className="backup-buttons"><button className="button secondary small" onClick={() => api.openFolder('backups').catch(fail)}><Icon name="folder" size={16} />保存先を開く</button><button className="button primary small" disabled={busy || working} onClick={backupNow}>{working ? '作成中…' : '今すぐバックアップ'}</button></div></div>
      <p className="hint">カード入りZIPを書き出すたびに自動で1世代保存します。古い世代は自動では消しません。保存先: <code>{state.backupDirectory}</code></p>
      {backups === null ? <p className="muted">読み込み中…</p> : !backups.length ? <p className="muted">まだバックアップはありません。</p> : <div className="backup-list">{backups.map(backup => <div className={'version-row ' + (backup.valid ? '' : 'broken')} key={backup.name}><div><strong>{formatDate(backup.createdAt)}</strong><small>{BACKUP_REASON[backup.reason]} · {backup.valid ? 'カード ' + backup.drafts + ' 枚 / 発行URL ' + backup.versions + ' 件' : '破損しているため復元できません'} · {formatBytes(backup.bytes)}</small></div>{backup.valid && <button className="button secondary small" disabled={busy || working} onClick={() => setRestoreName(backup.name)}>この時点に戻す</button>}</div>)}</div>}
      {restoreName && <div className="stop-confirm" role="alertdialog" aria-label="復元の確認"><p><strong>{formatDate(backups?.find(b => b.name === restoreName)?.createdAt)}</strong> の状態に戻します。現在のデータは復元の直前に自動で退避します。発行済みの短縮コードの台帳は巻き戻さず、同じコードを再発行しません。公開先のサイトは変わらないため、復元後に必要ならZIPを書き出し直してください。</p><button className="button danger" disabled={busy} onClick={() => restore(restoreName)}>復元を実行する</button><button className="button secondary" disabled={busy} onClick={() => setRestoreName(null)}>キャンセル</button></div>}
    </section>
    <section className="panel setup-guide"><div className="panel-heading"><h2>初回の公開手順</h2></div><ol><li><strong>公開先作成用ZIPを作る</strong><p>カードがなくても作成できます。書き出したZIPを、ご自身の静的サイト公開先へアップロードしてください。</p><button className="button secondary" disabled={busy} onClick={() => perform(() => api.exportBootstrap(), '公開先作成用ZIPを書き出し中…', '公開先作成用ZIPを保存しました。保存フォルダーからアップロードしてください。')}>公開先作成用ZIPを書き出す</button></li><li><strong>発行されたサイトのURLを設定する</strong><p>実際に取得したHTTPSの公開URLを、この画面の公開先URLに登録します。</p></li><li><strong>カードを作り、カード入りZIPへ更新する</strong><p>カード管理で下書きを保存し、書き出し画面からZIPを作成します。同じ公開先へ、サイト全体をアップロードしてください。</p></li><li><strong>短縮URLを使う</strong><p>書き出し後に短縮URLをコピーできます。カード表示と遷移は、実際の公開先で確認してください。</p></li></ol><div className="info-box">管理データと公開ZIPは別です。管理データのJSONや下書きを公開先へアップロードしないでください。</div></section>
  </>;
}
