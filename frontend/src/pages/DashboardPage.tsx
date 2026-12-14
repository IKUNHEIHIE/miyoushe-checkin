import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarCheck, CalendarDays, Plus, RefreshCw, ChevronRight, Settings2,
  Clock3, Gamepad2, Coins, CircleCheck, CircleAlert, UserRound, History
} from 'lucide-react';
import { apiClient, ApiClientError } from '../api/client';
import { useApp } from '../context/AppContext';
import { CommunitySignButton, communityVerification } from '../components/CommunitySignButton';
import { STEP_STATE_LABELS, type Account, type AccountPage, type Dashboard, type Run, type RunState, type Schedule, type RunStep } from '../types/openapi';
import { formatPadTwo, generateIdempotencyKey, shanghaiDay } from '../utils/format';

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

function shortDate(iso: string, showDay = true) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    ...(showDay ? { month: 'numeric', day: 'numeric' } : {})
  }).format(Date.parse(iso));
}

function completed(step: RunStep) {
  return step.state === 'succeeded' || step.state === 'already_completed';
}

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
  const [history, setHistory] = useState<Run[]>([]);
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
  const today = shanghaiDay();
  const run = history.find(item => item.id === activeRunId) ?? history[0] ?? null;
  const todaysRuns = history.filter(item => item.businessDate === today);
  const communityRun = todaysRuns.find(item => item.taskKinds.includes('community_sign')) ?? null;
  const verification = communityEnabled && communityVerification(communityRun);
  const gameSteps = new Map<string, RunStep>();
  let points = 0;
  // A later retry may omit the rewards already claimed by a role today.
  for (const item of todaysRuns) {
    points += item.confirmedRewardPoints;
    for (const step of item.steps) {
      if (step.taskKind !== 'game_sign') continue;
      const key = step.gameRoleId ?? step.id;
      const later = gameSteps.get(key);
      if (!later || (completed(step) && (!completed(later) || (!later.rewards?.length && step.rewards?.length)))) {
        gameSteps.set(key, step);
      }
    }
  }
  const roles = [...gameSteps.values()];
  const signedGames = roles.filter(completed).length;
  const coinStep = communityRun?.steps.find(step => step.taskKind === 'community_sign');
  const coinDone = !!coinStep && completed(coinStep);
  const gameDone = roles.length > 0 && signedGames === roles.length;
  const coinStatus = !communityEnabled ? '未开启' : verification === 'pending' ? '等待验证' :
    verification === 'expired' ? '验证已过期' : coinDone ? '已打卡' :
    coinStep ? STEP_STATE_LABELS[coinStep.state] : '待打卡';
  const gameStatus = !gameEnabled ? '未开启' : roles.length ? `${signedGames} / ${roles.length} 已签到` : '待签到';
  const scheduleLabel = !schedule ? '读取中…' : autoEnabled ? '自动签到已开启' : schedule.enabled ? '自动签到已暂停' : '自动签到未开启';

  useEffect(() => {
    let current = true;
    Promise.all([
      apiClient.getAccountSchedule(account.id),
      apiClient.listRuns({ accountId: account.id, limit: 50 })
    ]).then(([scheduleResponse, history]) => {
      if (!current) return;
      setError('');
      setSchedule(scheduleResponse.data);
      setHistory(history.data.items);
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
        setHistory(previous => [response.data, ...previous.filter(item => item.id !== id)]);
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
      setHistory(previous => [response.data, ...previous.filter(item => item.id !== response.data.id)]);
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
      <header className="sign-card-heading">
        <Link to={detailsUrl} className="sign-identity">
          <span className="avatar"><UserRound size={23} /></span>
          <div><h3>{name}</h3><span>{account.phoneMasked}</span></div>
        </Link>
        <div className="button-row">
          <Link to={detailsUrl} className="btn btn-ghost btn-sm"><Settings2 size={16} />账号设置</Link>
          {needsLogin ? (
            <button type="button" className="btn btn-primary" onClick={() => openReloginAccount(account)}>重新登录</button>
          ) : run?.state === 'awaiting_verification' && run.challengeId && (verification !== 'pending' || run.id !== communityRun?.id) ? (
            <button type="button" className="btn btn-primary" onClick={resumeVerification}>继续验证</button>
          ) : account.status === 'verification_required' && !verification ? (
            <Link className="btn btn-primary" to={detailsUrl}>查看验证</Link>
          ) : !verification && (
            <button type="button" className="btn btn-primary" disabled={busy || !account.enabled || !canSign || !loaded || Boolean(activeRunId || activeOperationId) || isRunning(run)}
              onClick={() => void signNow()}><CalendarCheck size={16} />{isRunning(run) ? '正在签到…' : '立即签到'}</button>
          )}
        </div>
      </header>
      {!account.enabled && <p className="alert-banner alert-warning">账号已停用，可在账号设置中恢复。</p>}
      {needsLogin && <p className="alert-banner alert-warning">登录已过期，请重新登录后继续签到。</p>}
      {error && <p className="sign-card-error" role="alert">{error}</p>}
      <div className="checkin-tasks">
        <section className="task-panel">
          <Link className="task-title" to={`${detailsUrl}#game-benefits`}>
            <span className="task-icon game"><Gamepad2 size={21} /></span>
            游戏福利
            <span className={gameDone ? 'task-result text-jade' : 'task-result'}>{loaded ? gameStatus : '…'}</span>
            <ChevronRight size={16} />
          </Link>
          {gameEnabled && roles.length > 0 && (
            <ul className="role-list">{roles.map(step => (
              <li key={step.id}>
                {completed(step) ? <CircleCheck size={15} className="text-jade" /> :
                  ['pending', 'running'].includes(step.state) ? <Clock3 size={15} /> : <CircleAlert size={15} className="text-amber" />}
                <span title={step.roleLabel}>
                  {step.gameName}
                  {roles.some(role => role !== step && role.gameName === step.gameName) && <small> · {step.roleLabel?.split(' (')[0]}</small>}
                </span>
                <small>{step.rewards?.map(reward => `${reward.name} × ${reward.count}`).join('、') ||
                  (completed(step) ? '已签到' : step.message)}</small>
              </li>
            ))}</ul>
          )}
        </section>
        <section className="task-panel">
          <Link className="task-title" to={`${detailsUrl}#myb`}>
            <span className="task-icon coins"><Coins size={20} /></span>
            米游币打卡
            <span className={`task-result ${verification ? 'text-amber' : coinDone ? 'text-jade' : ''}`}>{loaded ? coinStatus : '…'}</span>
            <ChevronRight size={16} />
          </Link>
          {verification && account.enabled && !needsLogin ? (
            <div className="coin-action" role="status">
              <span>{verification === 'pending' ? '请完成人机验证，继续社区签到。' : '今天还可以重新验证，补签米游币。'}</span>
              <CommunitySignButton account={account} run={communityRun} refresh={refresh}
                disabled={busy || isRunning(run) || !!activeOperationId} />
            </div>
          ) : communityEnabled && (
            <div className="coin-action">
              {coinDone ? (points ? <><strong className="coin-value">+{points}</strong> 今日到账</> : '今日社区签到已完成') :
                coinStep?.message ?? '完成社区签到后可获得米游币。'}
            </div>
          )}
        </section>
      </div>
      <footer className="sign-footer">
        <button type="button" className="schedule-toggle" aria-pressed={!!schedule?.enabled}
          aria-label={schedule?.enabled ? '关闭自动签到' : '开启自动签到'}
          disabled={busy || !loaded || !schedule || (!schedule.enabled && (!account.enabled || !canSign || needsLogin))}
          onClick={() => void toggleSchedule()}>
          <span className="toggle-track" />{scheduleLabel}
        </button>
        {autoEnabled && schedule && (
          <Link to={detailsUrl} className="schedule-time" title={schedule.nextRunAt ? '下次签到 ' + shortDate(schedule.nextRunAt) : undefined}>
            <Clock3 size={14} />每天 {formatPadTwo(schedule.hour)}:{formatPadTwo(schedule.minute)} 起
          </Link>
        )}
        {run && <Link className="latest-run" to={`/runs?runId=${run.id}`}>{resultLabels[run.state]} · {shortDate(run.createdAt, run.businessDate !== today)} <ChevronRight size={14} /></Link>}
      </footer>
    </article>
  );
}

export const DashboardPage: React.FC = () => {
  const { openAddAccount, accountsVersionTrigger } = useApp();
  const [page, setPage] = useState<AccountPage | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [summary, setSummary] = useState<Dashboard | null>(null);
  const [recent, setRecent] = useState<Run[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [paused, setPaused] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const cursor = cursors.at(-1);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, 60000);
    window.addEventListener('focus', refresh);
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [refresh]);

  useEffect(() => {
    if (accountsVersionTrigger === 0) return;
    setCursors([]);
  }, [accountsVersionTrigger]);

  useEffect(() => {
    let current = true;
    setError('');
    setRefreshing(true);
    Promise.all([apiClient.listAccounts({ limit: 12, cursor }), apiClient.getSystemSettings(),
      apiClient.getDashboard(), apiClient.listRuns({ limit: 5 })])
      .then(([accounts, settings, dashboard, records]) => {
        if (!current) return;
        setSummary(dashboard.data);
        setRecent(records.data.items.slice(0, 5));
        setPage(accounts.data);
        setPaused(settings.data.pauseScheduler);
      })
      .catch(failure => {
        if (current) setError(errorMessage(failure, '无法加载账号，请重试。'));
      }).finally(() => { if (current) setRefreshing(false); });
    return () => { current = false; };
  }, [cursor, revision, accountsVersionTrigger]);

  return (
    <div className="page-container sign-page">
      <header className="lake-banner">
        <div className="today-date">
          <CalendarDays size={16} />
          {new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'long' }).format(Date.now())}
        </div>
        <h1>今日签到</h1>
        <div className="today-stats">
          <div>可用账号<strong>{summary ? summary.activeAccountCount : '–'}<small> / {summary?.accountCount ?? '–'}</small></strong></div>
          <div>今日米游币<strong>{summary ? '+' + summary.todayConfirmedRewardPoints : '–'}</strong></div>
        </div>
      </header>
      <div className="section-heading">
        <h2>我的账号</h2>
        <button type="button" className="icon-btn" onClick={refresh} aria-label="刷新" title="刷新" disabled={refreshing}>
          <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
        </button>
        <button type="button" className="btn btn-primary add-account" onClick={openAddAccount} aria-label="添加米游社账号">
          <Plus size={17} />添加账号
        </button>
      </div>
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
      {page && recent.length > 0 && (
        <section className="panel-card recent-runs">
          <div className="section-heading">
            <h2><History size={19} />最近签到</h2>
            <Link to="/runs">全部记录 <ChevronRight size={15} /></Link>
          </div>
          {recent.map(item => {
            const owner = page.items.find(account => account.id === item.accountId);
            return <Link className="recent-run" to={`/runs?runId=${item.id}`} key={item.id}>
              <span>{owner?.remark || owner?.nickname || '查看账号'}</span>
              <span>{item.source === 'manual' ? '手动签到' : item.source === 'scheduled' ? '自动签到' : '重新签到'}</span>
              <time dateTime={item.createdAt}>{shortDate(item.createdAt)}</time>
              <span className={`badge badge-run-${item.state}`}>{resultLabels[item.state]}</span>
              <ChevronRight size={15} />
            </Link>;
          })}
        </section>
      )}
    </div>
  );
};
