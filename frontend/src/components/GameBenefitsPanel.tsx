import { useEffect, useRef, useState } from 'react';
import { Gift, RefreshCw, Play, Save } from 'lucide-react';
import { apiClient } from '../api/client';
import type { GameRolesSnapshot } from '../types/openapi';
import { formatShanghaiDateTime, shanghaiDay } from '../utils/format';

type Props = {
  accountId: string; enabled: boolean; selectedIds: string[]; busy: boolean;
  canSignWhileWaiting?: boolean;
  onEnabledChange: (enabled: boolean) => void; onSelectionChange: (ids: string[]) => void;
  onSave: () => void; onSign: () => void;
};
const labels = { signed: '今日已签到', not_signed: '今日未签到', unknown: '状态待查询', unavailable: '暂未适配' };

export function GameBenefitsPanel({ accountId, enabled, selectedIds, busy, canSignWhileWaiting, onEnabledChange, onSelectionChange, onSave, onSign }: Props) {
  const [snapshot, setSnapshot] = useState<GameRolesSnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setSnapshot(null); setError(''); setRefreshing(false);
    void apiClient.getGameRoles(accountId).then(res => { if (current === generation.current) setSnapshot(res.data); })
      .catch(err => { if (current === generation.current) setError(err instanceof Error ? err.message : '读取角色失败'); });
    return () => { generation.current++; };
  }, [accountId]);
  const refresh = async () => {
    if (refreshing) return;
    const current = generation.current; setRefreshing(true); setError('');
    try { const result = await apiClient.refreshGameRoles(accountId); if (current === generation.current) setSnapshot(result.data); }
    catch (err) { if (current === generation.current) setError(err instanceof Error ? err.message : '刷新角色失败'); }
    finally { if (current === generation.current) setRefreshing(false); }
  };
  const roles = snapshot?.roles ?? [], all = selectedIds.length === 0;
  const today = shanghaiDay();
  const executable = roles.filter(r => r.executable);
  const toggle = (key: string) => {
    const current = all ? executable.map(r => r.id) : selectedIds;
    const next = current.includes(key) ? current.filter(id => id !== key) : [...current, key];
    if (next.length) onSelectionChange(next);
  };
  return <section className="panel-card mb-6" id="game-benefits" aria-labelledby="game-benefits-title">
    <div className="panel-header">
      <div><h2 className="panel-title" id="game-benefits-title"><Gift size={18} /> 签到福利 · 游戏奖励</h2>
        <p className="panel-desc">选择自动签到的游戏角色。</p></div>
      <button type="button" className="btn btn-secondary btn-sm" disabled={refreshing || busy} onClick={() => void refresh()}><RefreshCw size={14} className={refreshing ? 'spin' : ''} />{refreshing ? '正在查询角色…' : '刷新游戏角色'}</button>
    </div>
    {error && <div className="alert-banner alert-danger mb-3" role="alert">{error}</div>}
    <div className="form-stack mb-4">
      <label className="checkbox-inline"><input type="checkbox" checked={enabled} disabled={busy} onChange={e => onEnabledChange(e.target.checked)} />启用游戏签到</label>
      <label className="checkbox-inline"><input type="checkbox" checked={all} disabled={busy || !enabled || executable.length === 0} onChange={e => onSelectionChange(e.target.checked ? [] : executable.map(r => r.id))} />全部角色（含以后新增的角色）</label>
    </div>
    {roles.length > 0 ? <div className="table-wrap mb-4"><table className="data-table stack-table role-table">
      <thead><tr><th>选择</th><th>游戏 / 角色</th><th>今日状态</th><th>累计签到</th><th>本日奖励</th></tr></thead>
      <tbody>{roles.map(role => {
        const checked = role.lastCheckedAt ?? snapshot?.fetchedAt;
        const current = checked && shanghaiDay(Date.parse(checked)) === today;
        const status = current || role.status === 'unavailable' ? role.status : 'unknown';
        return <tr key={role.id}>
          <td><input type="checkbox" aria-label={`选择${role.gameName}角色${role.uid}`} checked={role.executable && (all || selectedIds.includes(role.id))} disabled={busy || !enabled || !role.executable || (!all && selectedIds.length === 1 && selectedIds.includes(role.id))} onChange={() => toggle(role.id)} /></td>
          <td><strong>{role.gameName} · {role.nickname}</strong><div className="text-xs text-muted">{role.uid} / {role.regionName}</div>{role.blockedReason && <div className="text-xs text-muted">{role.blockedReason}</div>}</td>
          <td><span className={`badge ${status === 'signed' ? 'badge-jade' : 'badge-slate'}`}>{labels[status]}</span></td>
          <td>{role.totalSignDays === null ? '—' : `${role.totalSignDays} 天`}</td>
          <td>{current && role.reward ? `${role.reward.name} × ${role.reward.count}` : '—'}</td>
        </tr>;
      })}</tbody>
    </table></div> : <p className="text-muted mb-4">点击「刷新游戏角色」查看已绑定的角色。</p>}
    <p className="text-xs text-muted mb-4">查询时间：{formatShanghaiDateTime(snapshot?.fetchedAt ?? null)}{snapshot?.stale ? '（请刷新角色查看最新状态）' : ''}</p>
    <div className="button-row">
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={onSave}><Save size={14} />保存签到设置</button>
      <button type="button" className="btn btn-primary" disabled={(busy && !canSignWhileWaiting) || !enabled} onClick={onSign}><Play size={14} />{canSignWhileWaiting ? '单独签到游戏福利' : '保存并立即签到福利'}</button>
    </div>
  </section>;
}
