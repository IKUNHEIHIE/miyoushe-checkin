import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiClient } from '../api/client';
import { PlatformSwitch } from '../components/Platform';
import type { TapRecord, TapRecordPage } from '../types/openapi';
import { formatShanghaiDateTime } from '../utils/format';

const labels = { scheduled: '自动签到', manual: '手动签到', login: '扫码连接', sync: '同步礼包', snapshot: '历史快照' };
const results = {
  succeeded: ['已完成', 'jade'], failed: ['失败', 'crimson'], pending: ['待确认', 'amber'],
  skipped: ['未执行', 'slate'], snapshot: ['升级前', 'slate']
};

function RecordRow({ record }: { record: TapRecord }) {
  const [result, color] = results[record.state];
  return <article className="tap-record">
    <div>
      <div className="tap-row"><strong>{labels[record.source]}</strong><span className={'badge badge-' + color}>{result}</span></div>
      <time dateTime={record.checkedAt}>{formatShanghaiDateTime(record.checkedAt)}</time>
    </div>
    <div>
      <strong>{record.activity || 'TapTap · 原神'}{record.total > 0 && ' · ' + record.days + ' / ' + record.total + ' 天'}</strong>
      <p>{record.message}</p>
    </div>
  </article>;
}

export function TapRecords() {
  const [page, setPage] = useState<TapRecordPage>();
  const [cursors, setCursors] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let current = true;
    setError('');
    setLoading(true);
    apiClient.listTapRecords(cursors.at(-1))
      .then(({ data }) => { if (current) setPage(data); })
      .catch(e => { if (current) setError(e instanceof Error ? e.message : '暂时无法读取签到记录。'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [cursors]);
  const next = page?.page.nextCursor;
  return <div className="page-container">
    <header className="page-header">
      <div>
        <div className="platform-heading"><h1 className="page-title">签到记录</h1><PlatformSwitch /></div>
        <p className="page-subtitle">查看 TapTap 原神签到和礼包同步结果，时间为北京时间。</p>
      </div>
      <button className="btn btn-secondary" disabled={loading} onClick={() => setCursors([])}>
        <RefreshCw size={15} className={loading ? 'spin' : ''} />刷新记录
      </button>
    </header>
    {error ? <p role="alert" className="alert-banner alert-warning">{error}</p> :
      loading ? <p className="state-box" role="status">正在读取签到记录…</p> :
      page && <section className="panel-card tap-history">
        {page.items.length ? page.items.map(record => <RecordRow key={record.id} record={record} />) :
          <p className="state-box">暂无记录，连接 TapTap 后的签到和同步结果会显示在这里。</p>}
      </section>}
    {(cursors.length > 0 || next) && <div className="button-row mt-4">
      <button className="btn btn-secondary btn-sm" disabled={loading || !cursors.length}
        onClick={() => setCursors(cursors.slice(0,-1))}>上一页</button>
      <button className="btn btn-secondary btn-sm" disabled={loading || !next || !!error}
        onClick={() => next && setCursors([...cursors, next])}>下一页</button>
    </div>}
  </div>;
}
