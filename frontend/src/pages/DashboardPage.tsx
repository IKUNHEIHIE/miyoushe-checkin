import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarCheck, PlusCircle, RefreshCw } from 'lucide-react';
import { apiClient, ApiClientError } from '../api/client';
import { useApp } from '../context/AppContext';
import { type Account, type AccountPage, type Run, type RunState, type Schedule } from '../types/openapi';
import { formatShanghaiDateTime, generateIdempotencyKey } from '../utils/format';

const resultLabels: Record<RunState, string> = {
  queued: '等待签到',
  running: '正在签到',
  awaiting_verification: '需要验证',
  succeeded: '签到完成',
  partially_succeeded: '部分签到成功',
  failed: '签到失败',
  outcome_unknown: '结果待确认',
  canceled: '已取消'
};

function isRunning(run: Run | null) {
  return run?.state === 'queued' || run?.state === 'running';
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiClientError ? error.message : fallback;
}

function SignInCard({ account, paused, refresh }: { account: Account; paused: boolean; refresh: () => void }) {
  const { openReloginAccount, enqueueChallenge } = useApp();
  const [loaded, setLoaded] = useState(false);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const runKey = useRef(generateIdempotencyKey());
  const name = account.remark || account.nickname;
  const needsLogin = account.status === 'reauth_required';
  const detailsUrl = `/accounts/${account.id}`;
  const autoEnabled = Boolean(schedule?.enabled && account.enabled && !paused && !needsLogin);
  const gameEnabled = account.taskKinds.includes('game_sign');
  const communityEnabled = account.taskKinds.includes('community_sign');
  const canSign = communityEnabled || gameEnabled;
  const activeRunId = account.activeRunId;
  const activeOperationId = account.activeCredentialOperationId;

  useEffect(() => {
    let current = true;
    setLoaded(false);
    Promise.all([
      apiClient.getAccountSchedule(account.id),
      activeRunId ? apiClient.getRun(activeRunId).then(response => response.data)
        : apiClient.listRuns({ accountId: account.id, limit: 1 }).then(response => response.data.items[0] ?? null)
    ]).then(([scheduleResponse, latestRun]) => {
      if (!current) return;
      setSchedule(scheduleResponse.data);
      setRun(latestRun);
      setLoaded(true);
    }).catch(failure => {
      if (current) setError(errorMessage(failure, '加载签到状态失败，请刷新重试。'));
    });
    return () => { current = false; };
  }, [account, activeRunId]);

  const watchedRunId = run && (isRunning(run) || run.state === 'awaiting_verification') ? run.id : null;
  useEffect(() => {
    if (!watchedRunId) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll(id: string) {
      try {
        const response = await apiClient.getRun(id);
        if (!current) return;
        setRun(response.data);
        if (!isRunning(response.data) && response.data.state !== 'awaiting_verification') {
          refresh();
          return;
        }
      } catch {
        // The next poll retries a temporary connection failure.
      }
      if (current) timer = setTimeout(() => void poll(id), 3000);
    }
    timer = setTimeout(() => void poll(watchedRunId), 1500);
    return () => { current = false; clearTimeout(timer); };
  }, [watchedRunId, refresh]);

  async function toggleSchedule() {
    if (!schedule || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await apiClient.updateAccountSchedule(account.id, {
        version: schedule.version,
        enabled: !schedule.enabled
      });
      setSchedule(response.data);
    } catch (failure) {
      setError(errorMessage(failure, '保存失败，请重试。'));
      if (failure instanceof ApiClientError && failure.code === 'VERSION_CONFLICT') refresh();
    } finally {
      setBusy(false);
    }
  }

  async function signNow() {
    if (busy || !canSign) return;
    setBusy(true);
    setError('');
    try {
      const response = await apiClient.createAccountRun(account.id, {
        communityIds: account.communityIds,
        taskKinds: account.taskKinds
      }, runKey.current);
      runKey.current = generateIdempotencyKey();
      setRun(response.data);
    } catch (failure) {
      if (failure instanceof ApiClientError && !failure.retryable) runKey.current = generateIdempotencyKey();
      setError(errorMessage(failure, '无法开始签到，请重试。'));
    } finally {
      setBusy(false);
    }
  }

  function resumeVerification() {
    if (run?.state !== 'awaiting_verification' || !run.challengeId) return;
    enqueueChallenge({ challengeId: run.challengeId, contextLabel: name, onAccepted: refresh });
  }

  return (
    <article className="panel-card sign-card" aria-label={name}>
      <div className="sign-card-heading">
        <div>
          <h2 className="panel-title">{name}</h2>
          <p className="panel-desc">{account.phoneMasked}</p>
        </div>
        <span className={`badge ${autoEnabled ? 'badge-jade' : 'badge-slate'}`}>
          {!schedule ? '正在读取签到设置' : autoEnabled ? '自动签到已开启' : schedule.enabled ? '自动签到已暂停' : '自动签到未开启'}
        </span>
      </div>
      <dl className="sign-card-facts">
        <div><dt>签到项目</dt><dd>{[communityEnabled && '社区签到', gameEnabled && '游戏福利'].filter(Boolean).join('、') || '未选择'}</dd></div>
        <div><dt>下次签到</dt><dd>{autoEnabled && schedule?.nextRunAt ? formatShanghaiDateTime(schedule.nextRunAt) : '暂无安排'}</dd></div>
        <div><dt>最近结果</dt><dd>{run ? <Link to={`/runs?runId=${run.id}`}>{resultLabels[run.state]} · {run.businessDate}</Link> : '暂无记录'}</dd></div>
      </dl>
      {!account.enabled && <p className="form-hint">该账号已停用，可在账号设置中恢复。</p>}
      {needsLogin && <p className="form-hint">账号登录已失效，重新登录后才能签到。</p>}
      {error && <p className="sign-card-error" role="alert">{error}</p>}
      <div className="button-row sign-card-actions">
        {needsLogin ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openReloginAccount(account)}>重新登录</button>
        ) : run?.state === 'awaiting_verification' && run.challengeId ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={resumeVerification}>继续验证</button>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || !account.enabled || !canSign || !loaded || Boolean(activeRunId || activeOperationId) || isRunning(run) || account.status === 'verification_required'} onClick={() => void signNow()}>立即签到</button>
        )}
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !loaded || !schedule || (!schedule.enabled && (!account.enabled || !canSign || needsLogin))} onClick={() => void toggleSchedule()}>
          {schedule?.enabled ? '关闭自动签到' : '开启自动签到'}
        </button>
        <Link to={`${detailsUrl}#game-benefits`} className="btn btn-ghost btn-sm">游戏福利</Link>
        <Link to={`${detailsUrl}#myb`} className="btn btn-ghost btn-sm">米游币</Link>
        <Link to={detailsUrl} className="btn btn-ghost btn-sm">{account.status === 'verification_required' && !run?.challengeId ? '查看验证' : '账号设置'}</Link>
      </div>
    </article>
  );
}

export const DashboardPage: React.FC = () => {
  const { openAddAccount, accountsVersionTrigger } = useApp();
  const [page, setPage] = useState<AccountPage | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [paused, setPaused] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const cursor = cursors.at(-1);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    if (accountsVersionTrigger === 0) return;
    setCursors([]);
  }, [accountsVersionTrigger]);

  useEffect(() => {
    let current = true;
    setError('');
    Promise.all([apiClient.listAccounts({ limit: 12, cursor }), apiClient.getSystemSettings()])
      .then(([accounts, settings]) => {
        if (!current) return;
        setPage(accounts.data);
        setPaused(settings.data.pauseScheduler);
      })
      .catch(failure => {
        if (current) setError(errorMessage(failure, '无法加载账号，请重试。'));
      });
    return () => { current = false; };
  }, [cursor, revision, accountsVersionTrigger]);

  return (
    <div className="page-container sign-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">签到</h1>
          <p className="page-subtitle">管理每日签到，查看每个账号的结果。</p>
        </div>
        <div className="button-row">
          {page && page.items.length > 0 && <Link to="/accounts" className="btn btn-ghost">管理账号</Link>}
          <button type="button" className="btn btn-secondary" onClick={refresh}><RefreshCw size={15} /> 刷新</button>
          <button type="button" className="btn btn-primary" onClick={openAddAccount}><PlusCircle size={16} /> 添加米游社账号</button>
        </div>
      </header>
      {paused && <p className="alert-banner alert-warning" role="status">全局自动签到已暂停。<Link to="/settings">打开设置</Link></p>}
      {error && <p className="alert-banner alert-danger" role="alert">{error}</p>}
      {!page && !error && <p className="state-box" role="status">正在加载账号…</p>}
      {page && page.items.length === 0 && (
        <section className="empty-hero-card">
          <CalendarCheck size={30} className="text-cobalt" />
          <h2>添加第一个账号</h2>
          <p>用米游社手机号验证后，就能在这里开启每日自动签到。</p>
        </section>
      )}
      {page && (
        <>
          <div className="sign-card-grid">{page.items.map(account => <SignInCard key={account.id} account={account} paused={paused} refresh={refresh} />)}</div>
          {(cursors.length > 0 || page.page.hasMore) && (
            <div className="button-row mt-4">
              <button type="button" className="btn btn-secondary btn-sm" disabled={!cursors.length} onClick={() => { setPage(null); setCursors(value => value.slice(0, -1)); }}>上一页</button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={!page.page.nextCursor} onClick={() => {
                const next = page.page.nextCursor;
                if (!next) return;
                setPage(null);
                setCursors(value => [...value, next]);
              }}>下一页</button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
