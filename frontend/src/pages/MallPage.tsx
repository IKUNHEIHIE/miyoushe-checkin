import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Coins, Gift, MapPin, RefreshCw, Timer, X } from 'lucide-react';
import { apiClient } from '../api/client';
import type { MallGood, MallOrder, MallPanel, MallPreview } from '../types/openapi';
import { formatShanghaiDateTime } from '../utils/format';
import { MallAddressDialog } from './MallAddressDialog';
import './mall.css';

const shop = 'https://webstatic.mihoyo.com/app/community-shop/index.html';
const when = (at: string | null) => at ? formatShanghaiDateTime(at).replace(/^\d{4}[^\d]/, '').replace(/:\d{2}$/, '') : '开放兑换';
const inProgress = (o: MallOrder) => o.state === 'waiting' || o.state === 'submitting';
function countdown(at: string | null, now: number) {
  const left = at ? Math.ceil((Date.parse(at) - now) / 1000) : 0;
  if (left <= 0) return '';
  const days = Math.floor(left / 86400);
  return (days ? days + '天 ' : '') + [Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}
function ProductImage({ good }: { good: MallGood }) {
  const [broken, setBroken] = useState(false);
  return <div className="mall-photo">{good.image && !broken ?
    <img loading="lazy" src={good.image} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} /> :
    <Gift size={34} strokeWidth={1.4} />}</div>;
}

export function MallPage() {
  const { accountId } = useParams();
  return accountId ? <Center key={accountId} accountId={accountId} /> : null;
}

function Center({ accountId }: { accountId: string }) {
  const [panel, setPanel] = useState<MallPanel>();
  const [game, setGame] = useState('');
  const [mine, setMine] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<MallPreview>();
  const [addressOpen, setAddressOpen] = useState(false);
  const [target, setTarget] = useState('');
  const [repeat, setRepeat] = useState(false);
  const [now, setNow] = useState(Date.now);
  const offset = useRef(0);
  const seq = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const load = useCallback(async (refresh = false) => {
    const ticket = ++seq.current;
    const { data } = await (refresh ? apiClient.refreshMall(accountId) : apiClient.getMall(accountId));
    if (ticket !== seq.current) return;
    offset.current = Date.parse(data.serverTime) - Date.now();
    setNow(Date.now() + offset.current);
    setPanel(data);
    return data;
  }, [accountId]);
  const showError = (e: unknown) => setError(e instanceof Error ? e.message : '操作失败，请刷新重试');
  useEffect(() => {
    let live = true;
    setBusy('refresh');
    void load().then(data => {
      if (live && data && (!data.fetchedAt || Date.parse(data.serverTime) - Date.parse(data.fetchedAt) > 60000)) return load(true);
    }).catch(showError).finally(() => { if (live) setBusy(''); });
    const clock = setInterval(() => setNow(Date.now() + offset.current), 1000);
    return () => { live = false; seq.current++; clearInterval(clock); };
  }, [load]);
  const open = panel?.orders.filter(inProgress) ?? [];
  const poll = open.length > 0 && !busy && !preview && !addressOpen;
  // A countdown ending does not prove there is stock. Refresh once per batch.
  const refreshedBatch = useRef('');
  const dueBatch = panel?.goods.find(g => (g.at && Date.parse(g.at) <= now) ||
    (g.nextAt && Date.parse(g.nextAt) <= now));
  const dueKey = dueBatch?.at ?? dueBatch?.nextAt;
  useEffect(() => {
    if (!dueKey || busy || preview || addressOpen || document.hidden || refreshedBatch.current === dueKey) return;
    refreshedBatch.current = dueKey;
    setBusy('refresh');
    void load(true).catch(showError).finally(() => setBusy(''));
  }, [dueKey, busy, preview, addressOpen, load, now]);
  useEffect(() => {
    if (!poll) return;
    const timer = setInterval(() => { if (!document.hidden) void load().catch(showError); }, 4000);
    return () => clearInterval(timer);
  }, [load, poll]);
  useEffect(() => {
    if (!preview) return;
    const element = dialog.current;
    if (element?.showModal) element.showModal();
    else element?.setAttribute('open', '');
    return () => element?.close?.();
  }, [preview]);

  async function action(key: string, fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(key); setError(''); seq.current++;
    try { await fn(); }
    catch (e) { showError(e); }
    finally { setBusy(''); }
  }
  async function choose(g: MallGood) {
    const { data } = await apiClient.previewMall(accountId, g.id);
    setPreview(data); setRepeat(false); setTarget(data.targets.length === 1 ? data.targets[0].id : '');
  }
  async function refreshAddresses(p: MallPreview) {
    const { data } = await apiClient.previewMall(accountId, p.good.id);
    if (data.good.kind !== 'address' || data.good.id !== p.good.id) throw new Error('商品已变更，请重新选择商品。');
    if (!data.targets.length) throw new Error('还没有查到收货地址，请确认已保存到同一个米哈游通行证。');
    const added = data.targets.filter(t => !p.targets.some(old => old.id === t.id));
    setTarget(added.length === 1 ? added[0].id : data.targets.length === 1 ? data.targets[0].id : '');
    setPreview(data);
    setError('');
  }
  async function confirm(p: MallPreview) {
    await apiClient.reserveMall(accountId, { goodsId: p.good.id, targetId: target, quote: p.quote, repeat });
    setPreview(undefined); setMine(true);
    await load();
  }
  const games = [...new Set(panel?.goods.map(g => g.game))];
  const selected = games.includes(game) ? game : '';
  const goods = panel?.goods.filter(g => !selected || g.game === selected) ?? [];
  const uncertain = panel?.orders.some(o => o.state === 'unknown');
  const refresh = () => action('refresh', () => load(!!panel));
  return <div className="mall">
    <Link to={'/accounts/' + accountId + '#myb'} className="mall-back"><ArrowLeft size={16} />{panel?.account ?? '账号详情'}</Link>
    <header className="mall-top">
      <h1 className="page-title">兑换中心</h1>
      {panel && <button type="button" className="btn btn-secondary btn-sm mall-address-entry" onClick={() => setAddressOpen(true)}>
        <MapPin size={15} />添加收货地址
      </button>}
      <span className="mall-coins"><Coins size={17} />{panel?.balance?.toLocaleString() ?? '—'} 米游币</span>
      <button className="icon-btn" disabled={!!busy} onClick={refresh} aria-label={panel?.enabled ? '刷新商品与余额' : '刷新商品'}><RefreshCw size={17} className={busy === 'refresh' ? 'spin' : ''} /></button>
    </header>
    <div className="mall-tabs">
      <button aria-pressed={!mine} onClick={() => setMine(false)}>全部商品</button>
      <button aria-pressed={mine} onClick={() => setMine(true)}>我的预约{open.length ? ' (' + open.length + ')' : ''}</button>
      <a href={shop} target="_blank" rel="noreferrer">官方兑换中心 ↗</a>
    </div>
    {error && !preview && <p role="alert" className="alert-banner alert-danger">{error}</p>}
    {panel && !panel.enabled && !mine && <p className="form-hint">当前仅浏览商品，兑换请前往米游社。</p>}
    {panel?.enabled && panel.paused && <p className="panel-card">账号或全局计划已暂停，暂停期间不会提交兑换。</p>}
    {uncertain && <p className="panel-card">有兑换结果待核对，已暂停该账号的后续兑换。请查看米游社兑换记录。</p>}
    {mine ? <div className="mall-orders">
      {!panel?.orders.length && <p className="state-box">暂无预约</p>}
      {panel?.orders.map(o => <article key={o.id} className="panel-card">
        <ProductImage good={o.good} />
        <div><strong>{o.good.name}</strong>
          <small>{o.good.price.toLocaleString()} 米游币 · {o.target.label}</small>
          <small>{when(o.good.at)} 北京时间{inProgress(o) && o.repeat ? ' · 本期续约' : ''}</small>
          <span className={'mall-status ' + o.state}>{o.message} {o.state === 'waiting' && countdown(o.good.at, now)}</span>
        </div>
        {o.state === 'unknown' && <div className="mall-resolution">
          {['已兑换', '未兑换'].map((label, i) => <button key={label} disabled={!!busy} className="btn btn-secondary btn-sm"
            onClick={() => {
              if (window.confirm('已在米游社核对「' + o.good.name + '」' + label + '？确认后恢复其他预约，不会重新提交这笔兑换。'))
                void action(o.id, async () => { await apiClient.resolveMall(accountId, o.id, i === 0); await load(); });
            }}>核对为{label}</button>)}
        </div>}
        {o.state === 'waiting' && <button className="btn btn-secondary btn-sm" disabled={!!busy}
          onClick={() => action(o.id, async () => { await apiClient.cancelMall(accountId, o.id); await load(); })}>取消预约</button>}
      </article>)}
    </div> : <>
      {!!games.length && <div className="mall-games">{['', ...games].map(g =>
        <button key={g} aria-pressed={selected === g} onClick={() => setGame(g)}>{g || '全部'}</button>)}</div>}
      {busy === 'refresh' && <p role="status">正在同步商品…</p>}
      {panel && !busy && !error && !goods.length && <p className="state-box">当前暂无商品</p>}
      <section className="mall-grid">{goods.map(g => {
        const reserved = open.some(o => o.good.id === g.id);
        const done = panel?.orders.some(o => o.good.id === g.id && o.state === 'succeeded' && o.good.end === g.end);
        const remaining = countdown(g.at, now);
        const ended = !!g.end && Date.parse(g.end) <= now;
        const stale = !!g.at && !remaining;
        const soldOut = !g.at && !g.unlimited && g.stock === 0;
        const unknown = !g.at && !g.unlimited && g.stock == null;
        const status = ended ? '已结束' : stale ? '待刷新库存' : soldOut ? '已售罄' : unknown ? '库存未知' : '';
        const reason = done ? '已兑换' : g.kind === 'unsupported' ? '请到官方兑换' : status;
        const available = !status && !g.at;
        const batch = g.nextStock != null && g.nextAt === g.at ? '下批 ' + g.nextStock.toLocaleString() + ' 份' : '即将开抢';
        const quantity = available ? (g.unlimited ? '不限量' : '现货 ' + g.stock?.toLocaleString() + ' 份') : status || batch;
        return <article key={g.id} className="panel-card mall-item">
          <ProductImage good={g} />
          <small className={available ? 'mall-in-stock' : ''}>{g.game} · {quantity}</small>
          <h2>{g.name}</h2>
          <strong className="mall-coins"><Coins size={16} />{g.price.toLocaleString()}</strong>
          <small>{status ? null : remaining ? when(g.at) + ' 北京时间' : '现在可兑换'}</small>
          <span className="mall-count">{!ended && remaining ? <><Timer size={14} />{remaining}</> :
            available && g.nextAt && Date.parse(g.nextAt) > now ? <small>下次补货 {when(g.nextAt)}</small> : null}</span>
          {(panel?.enabled || reserved) && <button className={'btn ' + (reserved ? 'btn-secondary' : 'btn-primary')}
            disabled={!!busy || !reserved && (!!reason || !panel?.enabled || panel.paused || uncertain)}
            onClick={() => reserved ? setMine(true) : action(g.id, () => choose(g))}>
            {reserved ? '已预约 ✓' : reason || (busy === g.id ? '核对中…' : remaining ? '预约抢货' : '立即兑换')}
          </button>}
        </article>;
      })}</section>
      {panel?.fetchedAt && <p className="form-hint">上次同步 {formatShanghaiDateTime(panel.fetchedAt)} · 库存以官方为准</p>}
    </>}
    {preview && <dialog ref={dialog} className="mall-confirm" aria-label="确认兑换" onCancel={e => { e.preventDefault(); if (!busy) setPreview(undefined); }}>
      <div className="mall-top"><h2>{preview.good.at ? '预约抢货' : '立即兑换'}</h2>
        <button className="icon-btn" disabled={!!busy} aria-label="关闭" onClick={() => setPreview(undefined)}><X size={18} /></button></div>
      <strong>{preview.good.name} × 1</strong>
      <p>{panel?.account} · 余额 {preview.balance.toLocaleString()} 米游币</p>
      <p>{preview.good.at ? formatShanghaiDateTime(preview.good.at) + ' 北京时间' :
        (preview.good.unlimited ? '不限量' : '现货 ' + preview.good.stock?.toLocaleString() + ' 份') + ' · 确认后立即尝试兑换'}</p>
      {preview.targets.length > 0 && <label>{preview.good.kind === 'address' ? '收货地址' : preview.good.kind === 'role' ? '接收角色' : '接收账号'}
        <select className="form-control" value={target} onChange={e => setTarget(e.target.value)}>
          <option value="" disabled>请选择</option>
          {preview.targets.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </label>}
      {preview.good.kind === 'address' && <div className="mall-address-actions">
        {!preview.targets.length && <small>此商品需要收货地址，当前账号还没有地址。</small>}
        <button className="btn btn-secondary" disabled={!!busy} onClick={() => setAddressOpen(true)}>
          <MapPin size={16} />添加收货地址
        </button>
        {preview.balance < preview.good.price && <small className="text-crimson">余额不足，还差 {(preview.good.price - preview.balance).toLocaleString()} 米游币</small>}
      </div>}
      {preview.good.end && <label className="mall-repeat"><input type="checkbox" checked={repeat} onChange={e => setRepeat(e.target.checked)} />售罄时自动预约本期下一场</label>}
      {error && <p role="alert" className="text-crimson">{error}</p>}
      {preview.good.at && !countdown(preview.good.at, now) ?
        <button className="btn btn-primary" disabled={!!busy} onClick={() => action('recheck', () => choose(preview.good))}>场次已开始，重新核对库存</button> :
        <button className="btn btn-primary" disabled={!!busy || !target || preview.balance < preview.good.price} onClick={() => action('reserve', () => confirm(preview))}>
          {busy ? '提交中…' : (preview.good.at ? '确认预约' : '确认兑换') + ' · ' + preview.good.price.toLocaleString() + ' 米游币'}</button>}
    </dialog>}
    {addressOpen && panel && <MallAddressDialog account={panel.account} onClose={() => setAddressOpen(false)}
      onRefresh={preview?.good.kind === 'address' ? () => refreshAddresses(preview) : undefined} />}
  </div>;
}
