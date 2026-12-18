import { useEffect, useRef, useState } from 'react';
import { Check, CircleCheck, Copy, ExternalLink, Gift, Plus, QrCode, RefreshCw, Ticket, X } from 'lucide-react';
import { apiClient } from '../api/client';
import type { TapCode, TapLogin, TapPanel, SuccessEnvelope } from '../types/openapi';
import { formatShanghaiDateTime } from '../utils/format';

function Coupon({ item, disabled, mark }: { item: TapCode; disabled: boolean; mark: () => void }) {
  const [feedback, setFeedback] = useState('');
  const code = useRef<HTMLElement>(null);
  const expired = item.expiresAt && Date.parse(item.expiresAt) <= Date.now();
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 2800);
    return () => clearTimeout(timer);
  }, [feedback]);
  async function copy() {
    try { await navigator.clipboard.writeText(item.code); setFeedback('已复制'); }
    catch {
      if (code.current) window.getSelection()?.selectAllChildren(code.current);
      setFeedback('请手动复制');
    }
  }
  return <article className={'panel-card tap-ticket' + (item.used || expired ? ' muted-ticket' : '')}>
    <div className="tap-ticket-body">
      <div className="tap-row"><Gift size={17} /><h3>{item.title}</h3>
        <span className={'badge ' + (item.used || expired ? 'badge-slate' : 'badge-jade')}>{item.used ? '已使用' : expired ? '已过期' : '未使用'}</span>
      </div>
      <div className="tap-row tap-key">
        <code ref={code}>{item.code}</code>
        <button className="btn btn-secondary btn-sm" onClick={() => void copy()} aria-live="polite">
          {feedback === '已复制' ? <Check size={15} /> : <Copy size={15} />}{feedback || '复制'}
        </button>
      </div>
      <p className="text-muted text-xs">
        {item.source === 'version' ? <strong className="text-amber">版本礼包 · 每版本一次</strong> : item.activity}
        {' · '}{formatShanghaiDateTime(item.receivedAt).slice(0,10)} 收录
      </p>
    </div>
    <div className="tap-row tap-ticket-foot">
      <span>{item.expiresAt ? formatShanghaiDateTime(item.expiresAt).slice(0,16) + ' 到期' : '有效期见活动说明'}</span>
      <button className="btn btn-ghost btn-sm" disabled={disabled} onClick={mark}>{item.used ? '撤销标记' : '标记已使用'}</button>
    </div>
  </article>;
}

export function TapPage() {
  const [panel, setPanel] = useState<TapPanel | null>(null);
  const [login, setLogin] = useState<TapLogin | null>(null);
  const [action, setAction] = useState('');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState('');
  const [unused, setUnused] = useState(false);
  const busy = !!action || !!panel?.busy;
  const showError = (e: unknown) => setError(e instanceof Error ? e.message : '操作失败，请重试。');

  useEffect(() => {
    if (action) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        if (login) {
          if (Date.parse(login.expiresAt) <= Date.now()) throw new Error('二维码已过期，请重新扫码。');
          const { data } = await apiClient.pollTapLogin(login.id);
          if (!current) return;
          if (data.state === 'expired') throw new Error('二维码已过期，请重新扫码。');
          if (data.state === 'connected') setLogin(null);
          else timer = setTimeout(refresh, 2000);
          return;
        }
        const { data } = await apiClient.getTapPanel();
        if (!current) return;
        setPanel(data);
        timer = setTimeout(refresh, data.busy ? 2000 : 60000);
      } catch (e) {
        if (!current) return;
        showError(e);
        if (login) setLogin(null);
        else timer = setTimeout(refresh, 15000);
      }
    }
    timer = setTimeout(refresh, login ? 1600 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [login, action]);

  async function scan() {
    setAction('qr'); setError('');
    try { setLogin((await apiClient.createTapLogin()).data); }
    catch (e) { showError(e); }
    finally { setAction(''); }
  }
  async function update(key: string, request: () => Promise<SuccessEnvelope<TapPanel>>) {
    if (busy) return;
    setAction(key); setError('');
    try {
      setPanel((await request()).data);
      if (key === 'add') { setCode(''); setAdding(false); setUnused(false); }
    } catch (e) { showError(e); }
    finally { setAction(''); }
  }
  const list = panel?.codes.filter(c => !unused || (!c.used && (!c.expiresAt || Date.parse(c.expiresAt) > Date.now()))) ?? [];
  return <div className="page-container tap-page">
    <header className="page-header">
      <div><h1 className="page-title">TapTap 原神签到</h1>
        <p className="page-subtitle">自动查找新活动，同步每日签到和版本礼包的兑换码。</p>
      </div>
      <a className="btn btn-secondary" href={panel?.url || 'https://www.taptap.cn/app/168332'} target="_blank" rel="noreferrer">
        打开活动 <ExternalLink size={15} />
      </a>
    </header>
    {error && <p role="alert" className="alert-banner alert-warning mb-4">{error}</p>}
    {!panel && !error && <p role="status">正在读取礼包…</p>}
    {panel && <>
      <section className="panel-card tap-banner">
        <div className="tap-info">
          <div className="tap-row tap-brand"><Ticket size={18} /> TAPTAP · 原神</div>
          {panel.connected ? <>
            <h2>{panel.activity || '原神专属签到活动'}</h2>
            <div className="tap-row tap-description">
              {panel.signed && <span className="tap-row text-jade"><CircleCheck size={16} />今日已签到</span>}
              {panel.total > 0 && <span>本期已签 {panel.days} / {panel.total} 天</span>}
              <span>{panel.duration}</span>
            </div>
            {panel.total > 0 && <div className="tap-progress" aria-hidden>{Array.from({length:panel.total}, (_, i) => <i className={i < panel.days ? 'done' : ''} key={i} />)}</div>}
            <div className="button-row">
              <button className="btn btn-primary" disabled={busy} onClick={() => void update('run', () => apiClient.runTap(false))}>
                <Gift size={16} />{action === 'run' ? '正在领取…' : panel.signed ? '检查并领礼包' : '签到并领礼包'}
              </button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => void update('sync', () => apiClient.runTap(true))}>
                <RefreshCw size={15} className={action === 'sync' ? 'spin' : ''} />同步礼包
              </button>
            </div>
            <p role="status" className="tap-message">{panel.busy ? '正在核对签到与礼包…' : panel.message}</p>
          </> : <>
            <h2>连接 TapTap 账号</h2>
            <p>用 TapTap App 扫码确认后，服务器会自动签到并领取礼包。</p>
            <p>每天北京时间 06:00 执行，可随时暂停。</p>
            {panel.message && <p className="text-amber">{panel.message}</p>}
            {!login && <button disabled={busy} className="btn btn-primary" onClick={() => void scan()}>
              <QrCode size={17} />{action === 'qr' ? '正在生成二维码…' : '扫码开启自动签到'}
            </button>}
          </>}
        </div>
        {login?.image && <div className="tap-qr">
          <button className="icon-btn" aria-label="关闭二维码" onClick={() => setLogin(null)}><X size={16}/></button>
          <img src={login.image} alt="TapTap 官方登录二维码" />
          <span>打开 TapTap 扫一扫并确认登录</span>
        </div>}
      </section>
      {panel.connected && <div className="tap-row tap-controls">
        <button className="schedule-toggle" aria-pressed={panel.enabled} disabled={busy}
          onClick={() => void update('schedule', () => apiClient.scheduleTap(!panel.enabled))}>
          <span className="toggle-track"/>每日 06:00 自动签到
        </button>
        {panel.paused && <span className="text-amber">全局计划已暂停</span>}
        {panel.checkedAt && <span className="text-muted text-xs">上次同步 {formatShanghaiDateTime(panel.checkedAt)}</span>}
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => {
          if (window.confirm('退出 TapTap 并停止自动签到？已保存的兑换码会保留。')) void update('disconnect', apiClient.disconnectTap);
        }}>退出 TapTap</button>
      </div>}
      <div className="section-heading">
        <h2>兑换码 <span className="text-muted">{panel.codes.length}</span></h2>
        <button className="btn btn-secondary btn-sm" onClick={() => setAdding(!adding)}>{adding ? '取消' : <><Plus size={15} />手动收录</>}</button>
      </div>
      {adding && <form className="panel-card tap-row mb-4" onSubmit={e => { e.preventDefault(); void update('add', () => apiClient.saveTapCode(code.trim())); }}>
        <input className="form-input" aria-label="兑换码" placeholder="粘贴在 App 领取的兑换码" value={code} maxLength={64} onChange={e => setCode(e.target.value)} />
        <button className="btn btn-primary" disabled={busy || !/^[a-zA-Z0-9_-]{6,64}$/.test(code.trim())}>保存</button>
      </form>}
      {panel.codes.length > 0 && <label className="checkbox-inline mb-3"><input type="checkbox" checked={unused} onChange={e => setUnused(e.target.checked)} />只看未使用且未过期的兑换码</label>}
      {list.length ? <div className="tap-grid">{list.map(item => <Coupon key={item.id} item={item} disabled={busy}
        mark={() => void update('mark', () => apiClient.markTapCode(item.id,!item.used))} />)}</div> :
      <div className="panel-card tap-empty"><Ticket size={30} /><h3>{unused ? '没有可用的兑换码' : '还没有兑换码'}</h3>
        <p>获得兑换码后，在原神「设置 → 账户 → 兑换码」中使用。实物和直发奖励不生成兑换码。</p>
      </div>}
    </>}
  </div>;
}
