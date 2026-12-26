import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, Gift,
  RefreshCw,
  ShieldAlert,
  KeyRound,
  Play,
  Save,
  Clock,
  Trash2,
  AlertTriangle
} from 'lucide-react';
import { apiClient, ApiClientError } from '../api/client';
import { useApp } from '../context/AppContext';
import { GameBenefitsPanel } from '../components/GameBenefitsPanel';
import { CommunitySignButton, communityVerification } from '../components/CommunitySignButton';
import {
  type Account,
  ACCOUNT_STATUS_LABELS,
  CREDENTIAL_STATUS_LABELS,
  type CredentialOperation,
  type CredentialOperationKind,
  type MissionSnapshot,
  type Run,
  type Schedule,
  type TaskKind
} from '../types/openapi';
import {
  formatPadTwo,
  formatRemainingDuration,
  formatShanghaiDateTime,
  generateIdempotencyKey,
  getNowMs,
  shanghaiDay
} from '../utils/format';

export const AccountDetailPage: React.FC = () => {
  const { accountId } = useParams<{ accountId: string }>();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const {
    capabilities,
    openReloginAccount,
    enqueueChallenge,
    pushToast,
    accountsVersionTrigger,
    triggerAccountsRefresh
  } = useApp();

  const [account, setAccount] = useState<Account | null>(null);
  const [missions, setMissions] = useState<MissionSnapshot | null>(null);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [activeCredOp, setActiveCredOp] = useState<CredentialOperation | null>(null);
  const [activeRun, setActiveRun] = useState<Run | null>(null);
  const [communityRun, setCommunityRun] = useState<Run | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);

  // Editable Account Form State
  const [remarkDraft, setRemarkDraft] = useState('');
  const [enabledDraft, setEnabledDraft] = useState(true);
  const [autoRefreshDraft, setAutoRefreshDraft] = useState(true);
  const [communityIdsDraft, setCommunityIdsDraft] = useState<number[]>([2]);
  const [taskKindsDraft, setTaskKindsDraft] = useState<TaskKind[]>(['community_sign']);
  const [gameRoleIdsDraft, setGameRoleIdsDraft] = useState<string[]>([]);
  const [savingAccount, setSavingAccount] = useState(false);
  const [accountConflict, setAccountConflict] = useState<{
    latestServerAccount: Account;
  } | null>(null);

  // Editable Schedule Form State
  const [schedEnabledDraft, setSchedEnabledDraft] = useState(false);
  const [schedHourDraft, setSchedHourDraft] = useState(6);
  const [schedMinuteDraft, setSchedMinuteDraft] = useState(0);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleConflict, setScheduleConflict] = useState<{
    latestServerSchedule: Schedule;
  } | null>(null);

  // Action busy flags
  const [refreshingMissions, setRefreshingMissions] = useState(false);
  const [missionsError, setMissionsError] = useState<ApiClientError | null>(null);
  const [credOpBusy, setCredOpBusy] = useState<CredentialOperationKind | null>(null);
  const [startingRun, setStartingRun] = useState(false);
  const [nowMs, setNowMs] = useState(() => getNowMs());
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const deleteKey = useRef<string | undefined>(undefined);
  const coinsPanelRef = useRef<HTMLDetailsElement>(null);

  const refreshMissionsKeyRef = useRef<string>(generateIdempotencyKey());
  const createRunKeyRef = useRef<string>(generateIdempotencyKey());

  useEffect(() => {
    const t = setInterval(() => setNowMs(getNowMs()), 2000);
    return () => clearInterval(t);
  }, []);

  const displayedAccountId = account?.id;
  useEffect(() => {
    if (displayedAccountId && hash === '#game-benefits') {
      document.getElementById('game-benefits')?.scrollIntoView?.({ block: 'start' });
    }
    if (displayedAccountId && hash === '#myb' && coinsPanelRef.current) {
      coinsPanelRef.current.open = true;
      coinsPanelRef.current.scrollIntoView?.({ block: 'start' });
    }
  }, [displayedAccountId, hash]);

  useEffect(() => {
    setDeleteOpen(false);
    setDeleteError('');
    deleteKey.current = undefined;
  }, [accountId]);

  const syncAccountToDraft = useCallback((acc: Account) => {
    setAccount(acc);
    setRemarkDraft(acc.remark);
    setEnabledDraft(acc.enabled);
    setAutoRefreshDraft(acc.autoRefresh);
    setCommunityIdsDraft(acc.communityIds);
    setTaskKindsDraft(acc.taskKinds);
    setGameRoleIdsDraft(acc.gameRoleIds ?? []);
  }, []);

  const syncScheduleToDraft = useCallback((sched: Schedule) => {
    setSchedule(sched);
    setSchedEnabledDraft(sched.enabled);
    setSchedHourDraft(sched.hour);
    setSchedMinuteDraft(sched.minute);
  }, []);

  const loadAll = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    setError(null);
    try {
      const [accRes, misRes, schedRes] = await Promise.all([
        apiClient.getAccount(accountId),
        apiClient.getAccountMissions(accountId),
        apiClient.getAccountSchedule(accountId)
      ]);
      const acc = accRes.data;
      syncAccountToDraft(acc);
      setMissions(misRes.data);
      syncScheduleToDraft(schedRes.data);

      // Recover activeCredentialOperationId or activeRunId on page load
      if (acc.activeCredentialOperationId) {
        try {
          const opRes = await apiClient.getCredentialOperation(acc.activeCredentialOperationId);
          setActiveCredOp(opRes.data);
        } catch {
          setActiveCredOp(null);
        }
      } else {
        setActiveCredOp(null);
      }

      try {
        const history = await apiClient.listRuns({ accountId, dateFrom: shanghaiDay(), limit: 50 });
        setActiveRun(history.data.items.find(item => item.id === acc.activeRunId) ?? null);
        setCommunityRun(history.data.items.find(item => item.taskKinds.includes('community_sign')) ?? null);
      } catch {
        setActiveRun(null);
        setCommunityRun(null);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err);
      }
    } finally {
      setLoading(false);
    }
  }, [accountId, syncAccountToDraft, syncScheduleToDraft]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, accountsVersionTrigger]);

  useEffect(() => {
    if (!activeRun) return;
    let current = true;
    const timer = setInterval(async () => {
      try {
        const { data } = await apiClient.getRun(activeRun.id);
        if (!current) return;
        if (['queued', 'running', 'awaiting_verification'].includes(data.state)) {
          setActiveRun(data);
          if (data.taskKinds.includes('community_sign')) setCommunityRun(data);
        } else {
          setActiveRun(null);
          void loadAll();
        }
      } catch { /* Retry on the next poll. */ }
    }, 3000);
    return () => { current = false; clearInterval(timer); };
  }, [activeRun?.id, loadAll]);

  // Poll active CredentialOperation if queued/running
  useEffect(() => {
    if (!activeCredOp) return;
    if (activeCredOp.state !== 'queued' && activeCredOp.state !== 'running') return;

    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void apiClient
        .getCredentialOperation(activeCredOp.id)
        .then((res) => {
          setActiveCredOp(res.data);
          setAccount(res.data.account);
          if (res.data.state === 'awaiting_verification' && res.data.challengeId) {
            enqueueChallenge({
              challengeId: res.data.challengeId,
              contextLabel: `${res.data.account.nickname} · 凭据操作`,
              onAccepted: () => {
                void apiClient.getCredentialOperation(res.data.id).then((updated) => {
                  setActiveCredOp(updated.data);
                  setAccount(updated.data.account);
                });
              }
            });
          } else if (res.data.state === 'succeeded') {
            pushToast({
              type: 'success',
              title:
                res.data.kind === 'check'
                  ? '登录状态检查完成'
                  : '已刷新游戏凭据',
              message: '账号状态快照已更新。'
            });
          }
        })
        .catch(() => {});
    }, 1200);

    return () => clearInterval(timer);
  }, [activeCredOp, enqueueChallenge, pushToast]);

  const handleStartCredOp = async (kind: CredentialOperationKind) => {
    if (!account || credOpBusy) return;
    setCredOpBusy(kind);
    try {
      const res = await apiClient.startCredentialOperation(
        account.id,
        { kind },
        generateIdempotencyKey()
      );
      setActiveCredOp(res.data);
      setAccount(res.data.account);
      // Immediately fetch once in case it settles quickly
      const pollRes = await apiClient.getCredentialOperation(res.data.id);
      setActiveCredOp(pollRes.data);
      setAccount(pollRes.data.account);

      if (pollRes.data.state === 'awaiting_verification' && pollRes.data.challengeId) {
        enqueueChallenge({
          challengeId: pollRes.data.challengeId,
          contextLabel: `${account.nickname} · ${kind === 'check' ? '检查登录状态' : '更新工作 Cookie'}`,
          onAccepted: () => {
            void apiClient.getCredentialOperation(pollRes.data.id).then((u) => {
              setActiveCredOp(u.data);
              setAccount(u.data.account);
            });
          }
        });
      } else if (pollRes.data.state === 'succeeded') {
        pushToast({
          type: 'success',
          title: kind === 'check' ? '登录状态检查通过' : '已刷新游戏凭据',
          message:
            kind === 'refresh_cookie'
              ? '工作 Cookie 已更新（注：不代表根凭据长期续期）。'
              : '最近检查时间已更新。'
        });
      } else if (pollRes.data.state === 'failed') {
        pushToast({
          type: 'error',
          title: '凭据操作未通过',
          message: pollRes.data.error?.message ?? '请重新登录该账号'
        });
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        pushToast({
          type: 'error',
          title: `凭据操作失败 (${err.code})`,
          message: err.message,
          requestId: err.requestId
        });
      }
    } finally {
      setCredOpBusy(null);
    }
  };

  const handleRefreshMissions = async () => {
    if (!account || refreshingMissions) return;
    setRefreshingMissions(true);
    setMissionsError(null);
    try {
      const res = await apiClient.refreshAccountMissions(
        account.id,
        refreshMissionsKeyRef.current
      );
      refreshMissionsKeyRef.current = generateIdempotencyKey();
      setMissions(res.data);
      pushToast({
        type: 'success',
        title: '米游币已刷新',
        message: '已同步官方余额和任务进度。'
      });
    } catch (err) {
      refreshMissionsKeyRef.current = generateIdempotencyKey();
      if (err instanceof ApiClientError) {
        setMissionsError(err);
      }
    } finally {
      setRefreshingMissions(false);
    }
  };

  const handleSaveAccountPreferences = async (overrideVersion?: number) => {
    if (!account || savingAccount) return;
    setSavingAccount(true);
    try {
      const res = await apiClient.updateAccount(account.id, {
        version: overrideVersion ?? account.version,
        remark: remarkDraft,
        enabled: enabledDraft,
        autoRefresh: autoRefreshDraft,
        communityIds: communityIdsDraft,
        taskKinds: taskKindsDraft,
        gameRoleIds: gameRoleIdsDraft
      });
      syncAccountToDraft(res.data);
      setAccountConflict(null);
      // Also refresh schedule so nextRunAt reflects account.enabled
      const schedRes = await apiClient.getAccountSchedule(account.id);
      syncScheduleToDraft(schedRes.data);

      pushToast({
        type: 'success',
        title: '账号备注与任务偏好已保存',
        message: `当前版本号已更新至 v${res.data.version}。`
      });
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'VERSION_CONFLICT') {
          const latest = await apiClient.getAccount(account.id);
          setAccount(latest.data);
          setAccountConflict({ latestServerAccount: latest.data });
        } else {
          pushToast({
            type: 'error',
            title: `保存失败 (${err.code})`,
            message: err.message,
            requestId: err.requestId
          });
        }
      }
    } finally {
      setSavingAccount(false);
    }
  };

  const handleSaveSchedule = async (overrideVersion?: number) => {
    if (!account || !schedule || savingSchedule) return;
    setSavingSchedule(true);
    try {
      const res = await apiClient.updateAccountSchedule(account.id, {
        version: overrideVersion ?? schedule.version,
        enabled: schedEnabledDraft,
        hour: schedHourDraft,
        minute: schedMinuteDraft,
        timezone: 'Asia/Shanghai'
      });
      syncScheduleToDraft(res.data);
      setScheduleConflict(null);
      pushToast({
        type: 'success',
        title: '自动签到设置已保存',
        message: res.data.enabled
          ? `每天北京时间 ${formatPadTwo(res.data.hour)}:${formatPadTwo(res.data.minute)} 后签到。`
          : '已关闭该账号的自动签到。'
      });
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'VERSION_CONFLICT') {
          const latest = await apiClient.getAccountSchedule(account.id);
          setSchedule(latest.data);
          setScheduleConflict({ latestServerSchedule: latest.data });
        } else {
          pushToast({
            type: 'error',
            title: `计划保存失败 (${err.code})`,
            message: err.message,
            requestId: err.requestId
          });
        }
      }
    } finally {
      setSavingSchedule(false);
    }
  };

  const confirmDelete = async () => {
    if (!account || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      deleteKey.current ??= generateIdempotencyKey();
      await apiClient.deleteAccount(account.id, deleteKey.current);
      triggerAccountsRefresh();
      pushToast({ type: 'success', title: '已从面板删除账号' });
      navigate('/', { replace: true });
    } catch (failure) {
      if (failure instanceof ApiClientError) {
        if (failure.code !== 'NETWORK_ERROR' && failure.code !== 'UPSTREAM_OUTCOME_UNKNOWN') deleteKey.current = undefined;
        setDeleteError(failure.code === 'ACCOUNT_BUSY' ? '该账号还有未结束的操作，结束后再试。' : failure.message);
      } else setDeleteError('删除失败，请重试。');
    } finally {
      setDeleting(false);
    }
  };

  const handleImmediateRun = async () => {
    if (!account || startingRun) return;
    setStartingRun(true);
    try {
      const res = await apiClient.createAccountRun(
        account.id,
        {
          communityIds: communityIdsDraft.length > 0 ? communityIdsDraft : [2],
          taskKinds: taskKindsDraft.length > 0 ? taskKindsDraft : ['community_sign'],
          gameRoleIds: gameRoleIdsDraft
        },
        createRunKeyRef.current
      );
      createRunKeyRef.current = generateIdempotencyKey();
      pushToast({
        type: 'info',
        title: '签到已提交',
        message: '可以在签到记录中查看进度。'
      });
      navigate(`/runs?runId=${res.data.id}`);
    } catch (err) {
      createRunKeyRef.current = generateIdempotencyKey();
      if (err instanceof ApiClientError) {
        pushToast({
          type: 'error',
          title: `无法启动任务 (${err.code})`,
          message: err.message,
          requestId: err.requestId
        });
      }
    } finally {
      setStartingRun(false);
    }
  };

  const handleImmediateGameRun = async () => {
    if (!account || startingRun || savingAccount) return;
    setStartingRun(true);
    try {
      if (!waitingOnCommunity) {
        const updated = await apiClient.updateAccount(account.id, { version: account.version, taskKinds: taskKindsDraft, gameRoleIds: gameRoleIdsDraft });
        syncAccountToDraft(updated.data);
      }
      const run = await apiClient.createAccountRun(account.id, { communityIds: [], taskKinds: ['game_sign'], gameRoleIds: gameRoleIdsDraft });
      navigate(`/runs?runId=${run.data.id}`);
    } catch (err) { if (err instanceof ApiClientError) pushToast({ type: 'error', title: '签到福利未启动', message: err.message, requestId: err.requestId }); }
    finally { setStartingRun(false); }
  };

  const toggleCommunityDraft = (cid: number, executable: boolean) => {
    if (!executable) return;
    setCommunityIdsDraft((prev) => {
      if (prev.includes(cid)) {
        return prev.length > 1 ? prev.filter((id) => id !== cid) : prev;
      }
      return [...prev, cid];
    });
  };

  const toggleTaskDraft = (kind: TaskKind, executable: boolean) => {
    if (!executable) return;
    setTaskKindsDraft((prev) => {
      if (prev.includes(kind)) {
        return prev.length > 1 ? prev.filter((k) => k !== kind) : prev;
      }
      return [...prev, kind];
    });
  };

  if (loading && !account) {
    return (
      <div className="page-container">
        <div className="state-box">
          <RefreshCw className="spin" size={20} />
          <span>正在加载账号详情、任务快照与每日计划...</span>
        </div>
      </div>
    );
  }

  if (error || !account) {
    return (
      <div className="page-container">
        <Link to="/accounts" className="btn btn-ghost btn-sm mb-4">
          <ArrowLeft size={15} /> 返回账号列表
        </Link>
        <div className="alert-banner alert-danger" role="alert">
          <ShieldAlert size={18} />
          <div>
            <strong>无法加载账号详情 ({error?.code ?? 'NOT_FOUND'})</strong>
            <p>{error?.message ?? '未找到指定账号'}</p>
          </div>
        </div>
      </div>
    );
  }

  const communitiesList = capabilities?.communities ?? [
    { id: 2, name: '原神', executable: true, verification: 'verified', blockedReason: null },
    {
      id: 6,
      name: '崩坏：星穹铁道',
      executable: false,
      verification: 'unverified',
      blockedReason: '待完成官方接口实测'
    }
  ];

  const tasksList = capabilities?.tasks ?? [
    {
      kind: 'community_sign',
      label: '社区签到',
      executable: true,
      verification: 'verified',
      blockedReason: null,
      rewardMode: 'automatic',
      requiresExplicitOptIn: false
    }
  ];
  const canSubmitCommunitySign = account.communitySignSupported !== false;
  const shanghaiDate = shanghaiDay(nowMs);
  const hasTodayMissions = !!missions?.fetchedAt && missions.businessDate === shanghaiDate;
  const dailySign = hasTodayMissions ? missions?.missions.find(m => m.kind === 'community_sign') : undefined;
  const verification = communityVerification(communityRun);
  const waitingOnCommunity = communityVerification(activeRun) === 'pending';
  const dailySignStatus = dailySign?.rewardClaimed ? '已打卡' : dailySign?.completed ? '待领奖' :
    verification === 'pending' ? '等待人机验证' : verification === 'expired' ? '验证已过期' : hasTodayMissions ? '待打卡' : '待查询';
  const accountBusy = !!account.activeRunId || !!account.activeCredentialOperationId;
  const canStartCoinSign = canSubmitCommunitySign && account.taskKinds.includes('community_sign') && account.enabled &&
    (waitingOnCommunity || (account.status === 'active' && !accountBusy));

  return (
    <div className="page-container">
      <div className="mb-3">
        <Link to="/" className="btn btn-ghost btn-sm">
          <ArrowLeft size={15} /> 返回签到首页
        </Link>
      </div>

      <header className="page-header">
        <div>
          <h1 className="page-title">{account.remark || account.nickname}</h1>
          <p className="page-subtitle">{account.phoneMasked} · {account.enabled ? ACCOUNT_STATUS_LABELS[account.status] : '账号已停用'}</p>
        </div>
        <div className="button-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={startingRun || !account.enabled || account.status !== 'active' || !!account.activeRunId || !!account.activeCredentialOperationId}
            onClick={() => void handleImmediateRun()}
          >
            <Play size={16} /> {startingRun ? '正在提交…' : '立即签到'}
          </button>
          <button type="button" className="btn btn-danger-outline" onClick={() => {
            setDeleteError('');
            setDeleteOpen(true);
          }}>
            <Trash2 size={16} /> 删除账号
          </button>
        </div>
      </header>

      {/* Recovery Banner if Active Operation or Run Requires Human Verification */}
      {((activeCredOp && activeCredOp.state === 'awaiting_verification' && activeCredOp.challengeId) ||
        (activeRun && activeRun.state === 'awaiting_verification' && activeRun.challengeId)) && (
        <div className="alert-banner alert-warning mb-5" role="region" aria-label="活动操作等待人工验证">
          <ShieldAlert size={20} />
          <div className="flex-1">
            <strong>需要你完成人机验证</strong>
            <p>完成验证后，面板会继续处理。</p>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              const chId = activeCredOp?.challengeId || activeRun?.challengeId;
              if (chId) {
                enqueueChallenge({
                  challengeId: chId,
                  contextLabel: `${account.nickname}`,
                  onAccepted: () => void loadAll()
                });
              }
            }}
          >
            立即完成人工验证
          </button>
        </div>
      )}

      {/* Re-auth Required Warning Banner */}
      {account.status === 'reauth_required' && (
        <div className="alert-banner alert-danger mb-5" role="alert">
          <KeyRound size={20} />
          <div className="flex-1">
            <strong>登录已失效</strong>
            <p>
              重新登录后即可继续签到。
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => openReloginAccount(account)}
          >
            <KeyRound size={14} /> 重新登录账号
          </button>
        </div>
      )}

      {/* SECTION 4: Daily Schedule (Fixed Asia/Shanghai + 0-10m Jitter) */}
      <section className="panel-card mb-4">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">自动签到时间</h2>
            <p className="panel-desc">开启后，每天在所选时间起 10 分钟内签到。</p>
          </div>
        </div>

        {scheduleConflict && (
          <div className="alert-banner alert-warning mb-4" role="alert">
            <AlertTriangle size={18} />
            <div>
              <strong>检测到计划版本冲突 (409 VERSION_CONFLICT)</strong>
              <p>
                服务端计划已更新至 <code>v{scheduleConflict.latestServerSchedule.version}</code>（最新时间：
                {formatPadTwo(scheduleConflict.latestServerSchedule.hour)}:
                {formatPadTwo(scheduleConflict.latestServerSchedule.minute)}）。请确认是否覆盖提交：
              </p>
              <div className="button-row mt-2">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    void handleSaveSchedule(scheduleConflict.latestServerSchedule.version)
                  }
                >
                  确认在最新 v{scheduleConflict.latestServerSchedule.version} 上保存修改
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    syncScheduleToDraft(scheduleConflict.latestServerSchedule);
                    setScheduleConflict(null);
                  }}
                >
                  采用服务端最新计划
                </button>
              </div>
            </div>
          </div>
        )}

        {schedule && (
          <div className="schedule-form">
            <div className="time-picker-row">
              <label className="checkbox-inline">
                <input type="checkbox" checked={schedEnabledDraft}
                  onChange={event => setSchedEnabledDraft(event.target.checked)} />
                开启自动签到
              </label>
              <div className="form-group">
                <label htmlFor="account-sign-time" className="form-label">每天（北京时间）</label>
                <input id="account-sign-time" type="time" className="form-input"
                  value={`${formatPadTwo(schedHourDraft)}:${formatPadTwo(schedMinuteDraft)}`}
                  onChange={event => {
                    const value = event.target.value;
                    if (!value) return;
                    const [hour, minute] = value.split(':').map(Number);
                    setSchedHourDraft(hour!);
                    setSchedMinuteDraft(minute!);
                  }} />
              </div>
            </div>
            {schedule.nextRunAt && <p className="form-hint">下次签到：{formatShanghaiDateTime(schedule.nextRunAt)}</p>}

            <div className="form-actions-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={savingSchedule}
                onClick={() => void handleSaveSchedule()}
              >
                <Save size={15} />
                {savingSchedule ? '正在保存…' : '保存时间'}
              </button>
            </div>
          </div>
        )}
      </section>

      <GameBenefitsPanel
        key={account.id}
        accountId={account.id}
        enabled={taskKindsDraft.includes('game_sign')}
        selectedIds={gameRoleIdsDraft}
        busy={savingAccount || startingRun || !!account.activeRunId || !!account.activeCredentialOperationId}
        canSignWhileWaiting={waitingOnCommunity && !startingRun && !savingAccount && account.taskKinds.includes('game_sign') && !account.activeCredentialOperationId}
        onEnabledChange={() => toggleTaskDraft('game_sign', !!capabilities?.tasks.some(t => t.kind === 'game_sign' && t.executable))}
        onSelectionChange={setGameRoleIdsDraft}
        onSave={() => void handleSaveAccountPreferences()}
        onSign={() => void handleImmediateGameRun()}
      />

      <details className="panel-card mb-4 account-disclosure">
        <summary>高级账号设置</summary>
        <div className="account-disclosure-body">
          <div className="panel-header">
            <div>

              <p className="panel-desc">
                修改备注、启停账号或选择社区签到项目。
              </p>
            </div>
          </div>

          {/* Optimistic Lock Conflict Banner for Account */}
          {accountConflict && (
            <div className="alert-banner alert-warning mb-4" role="alert">
              <AlertTriangle size={18} />
              <div>
                <strong>检测到账号配置版本冲突 (409 VERSION_CONFLICT)</strong>
                <p>
                  其他窗口已将账号更新至 <code>v{accountConflict.latestServerAccount.version}</code>
                  （服务端最新备注：<code>{accountConflict.latestServerAccount.remark || '无'}</code>）。
                  系统不会自动覆盖最新值，请确认如何处理你的修改：
                </p>
                <div className="button-row mt-2">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      void handleSaveAccountPreferences(accountConflict.latestServerAccount.version)
                    }
                  >
                    确认在最新 v{accountConflict.latestServerAccount.version} 基础上提交我的修改
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      syncAccountToDraft(accountConflict.latestServerAccount);
                      setAccountConflict(null);
                    }}
                  >
                    放弃本地修改并采用服务端最新值
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="form-stack">
            <div className="form-group">
              <label htmlFor="account-remark-input" className="form-label">
                账号备注 (最长 100 字符)
              </label>
              <input
                id="account-remark-input"
                type="text"
                maxLength={100}
                className="form-input"
                value={remarkDraft}
                onChange={(e) => setRemarkDraft(e.target.value)}
                placeholder="输入便于识别该米游社账号的备注"
              />
            </div>

            <div className="form-group">
              <span className="form-label">选择目标签到社区</span>
              <div className="capability-list">
                {communitiesList.map((c) => {
                  const checked = communityIdsDraft.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      className={`capability-option ${!c.executable ? 'capability-disabled' : ''}`}
                    >
                      <div className="cap-opt-left">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!c.executable}
                          onChange={() => toggleCommunityDraft(c.id, c.executable)}
                        />
                        <strong>{c.name}</strong>
                      </div>
                      <div className="cap-opt-right">
                        {c.executable ? (
                          <span className="badge badge-jade">已实测可用</span>
                        ) : (
                          <span className="badge badge-slate">
                            待适配 · {c.blockedReason || '尚未验证'}
                          </span>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="form-group">
              <span className="form-label">
                选择每日任务
              </span>
              <div className="capability-list">
                {tasksList.filter(t => t.executable).map((t) => {
                  const checked = taskKindsDraft.includes(t.kind);
                  const executable = t.executable && (t.kind !== 'community_sign' || canSubmitCommunitySign);
                  return (
                    <label
                      key={t.kind}
                      className={`capability-option ${!executable ? 'capability-disabled' : ''}`}
                    >
                      <div className="cap-opt-left">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!executable}
                          onChange={() => toggleTaskDraft(t.kind, executable)}
                        />
                        <div>
                          <strong>{t.label}</strong>{' '}
                          {t.requiresExplicitOptIn && (
                            <span className="badge badge-amber ml-2">手动开启</span>
                          )}
                          {t.blockedReason && (
                            <div className="text-xs text-muted mt-1">{t.blockedReason}</div>
                          )}
                        </div>
                      </div>
                      <div className="cap-opt-right">
                        {executable ? (
                          <span className="badge badge-jade">{t.verification === 'verified' ? '已实测可用' : '已适配'}</span>
                        ) : (
                          <span className="badge badge-slate">{t.executable ? '当前登录方式不可用' : '待适配禁用'}</span>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="form-group">
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={enabledDraft}
                  onChange={(e) => setEnabledDraft(e.target.checked)}
                />
                <span>启用账号，允许手动和自动签到</span>
              </label>

              <label className="checkbox-inline mt-2">
                <input
                  type="checkbox"
                  checked={autoRefreshDraft}
                  onChange={(e) => setAutoRefreshDraft(e.target.checked)}
                />
                <span>自动刷新游戏凭据</span>
              </label>
            </div>

            <div className="form-actions-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={savingAccount}
                onClick={() => void handleSaveAccountPreferences()}
              >
                <Save size={15} />
                {savingAccount ? '正在保存账号配置...' : '保存账号任务偏好'}
              </button>
            </div>
          </div>
        </div>
      </details>

      <details id="myb" ref={coinsPanelRef} className="panel-card mb-4 account-disclosure">
        <summary>米游币与社区任务</summary>
        <div className="account-disclosure-body">
          <div className="panel-header">
            <p className="panel-desc">
              {missions?.fetchedAt
                ? `上次查询 ${formatShanghaiDateTime(missions.fetchedAt)}${missions.stale ? ' · 可刷新' : ''}`
                : '刷新任务可查询官方余额和今日进度。'}
            </p>
            <Link className="btn btn-secondary btn-sm" to={'/accounts/' + accountId + '/mall'}><Gift size={15} />兑换中心</Link>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={refreshingMissions || accountBusy}
              onClick={() => void handleRefreshMissions()}
            >
              <RefreshCw size={14} className={refreshingMissions ? 'spin' : ''} />
              {refreshingMissions ? '正在查询…' : '刷新任务'}
            </button>
          </div>

          {missionsError && (
            <div className="alert-banner alert-danger mb-4" role="alert">
              <ShieldAlert size={18} />
              <div className="flex-1">
                <strong>米游币查询失败</strong>
                <p>{missionsError.message}</p>
              </div>
              {missionsError.code === 'ACCOUNT_REAUTH_REQUIRED' && (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => openReloginAccount(account)}>
                  重新登录
                </button>
              )}
            </div>
          )}

          <div className="metric-grid metric-grid-3 mb-4">
            <div className="metric-card">
              <span className="metric-label">米游币余额</span>
              <div className="metric-value mono" data-testid="mission-total-points">
                {missions?.totalPoints != null ? `${missions.totalPoints} 米游币` : '尚未获取'}
              </div>
            </div>
            <div className="metric-card">
              <span className="metric-label">今日已获得</span>
              <div className="metric-value mono" data-testid="mission-today-points">
                {hasTodayMissions && missions?.todayReceivedPoints != null ? `${missions.todayReceivedPoints} 米游币` : '尚未获取'}
              </div>
            </div>
            <div className="metric-card">
              <span className="metric-label">社区签到</span>
              <div className="metric-value" data-testid="mission-sign-status">{dailySignStatus}</div>
            </div>
          </div>

          {canStartCoinSign && (waitingOnCommunity || (!dailySign?.completed && !dailySign?.rewardClaimed)) && (
            <div className="button-row mb-3">
              <CommunitySignButton account={account} run={communityRun} disabled={startingRun || refreshingMissions} refresh={loadAll} />
            </div>
          )}
          {(!canSubmitCommunitySign || account.status === 'reauth_required') && (
            <div className="button-row mb-3">
              <button type="button" className="btn btn-secondary btn-sm" disabled={accountBusy} onClick={() => openReloginAccount(account, true)}>
                <KeyRound size={14} /> 授权米游币打卡
              </button>
            </div>
          )}
          {canStartCoinSign && <p className="form-hint mb-3">{schedule?.enabled ? '米游币打卡已加入每日服务器计划。' : '在上方开启自动签到后，服务器会每天打卡。'}</p>}
          {dailySignStatus === '待领奖' && <p className="form-hint mb-3">可到米游社 App → 我的 → 米游币查看奖励。</p>}
          {hasTodayMissions && !!missions?.missions.length && (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th scope="col">任务</th><th scope="col">进度</th></tr></thead>
                <tbody>
                  {missions.missions.map(m => (
                    <tr key={m.id}>
                      <td>{m.label}</td>
                      <td>
                        <span className={`badge ${m.rewardClaimed ? 'badge-jade' : 'badge-slate'}`}>
                          {m.rewardClaimed ? '已领取' : m.completed ? '待领取' : '待完成'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </details>

      <details className="panel-card mb-4 account-disclosure">
        <summary>登录状态与诊断</summary>
        <div className="account-disclosure-body">
          <div className="panel-header">
            <div>

              <p className="panel-desc">
                游戏凭据可按需刷新。米游社登录失效后，请重新登录。
              </p>
            </div>
            <div className="button-row">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={credOpBusy !== null}
                onClick={() => void handleStartCredOp('check')}
              >
                <RefreshCw size={14} className={credOpBusy === 'check' ? 'spin' : ''} />
                检查登录状态
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={credOpBusy !== null}
                onClick={() => void handleStartCredOp('refresh_cookie')}
              >
                <RefreshCw size={14} className={credOpBusy === 'refresh_cookie' ? 'spin' : ''} />
                刷新游戏凭据
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => openReloginAccount(account)}
              >
                <KeyRound size={14} /> 重新登录
              </button>
            </div>
          </div>

          <div className="telemetry-grid">
            <div className="telemetry-item">
              <span className="telemetry-label">工作凭据状态</span>
              <span className="telemetry-value">
                {CREDENTIAL_STATUS_LABELS[account.credential.status]}
              </span>
            </div>

            <div className="telemetry-item">
              <span className="telemetry-label">上次检查</span>
              <span className="telemetry-value mono">
                {formatShanghaiDateTime(account.credential.lastCheckedAt)}
              </span>
            </div>

            <div className="telemetry-item">
              <span className="telemetry-label">Cookie 保存期限（可能提前失效）</span>
              <span className="telemetry-value mono">
                {account.credential.cookieStorageExpiresAt ? (
                  <>
                    <Clock size={13} style={{ display: 'inline', marginRight: 4 }} />
                    剩余 {formatRemainingDuration(account.credential.cookieStorageExpiresAt, nowMs)}
                    <div className="text-xs text-muted mt-1">
                      到期时间：{formatShanghaiDateTime(account.credential.cookieStorageExpiresAt)}（来源：
                      {account.credential.expirySource === 'exchange_expires_in' ? '官方换取接口' : 'Cookie 保存期限'}，服务端可能提前使 Cookie 失效）
                    </div>
                  </>
                ) : (
                  '无有效保存期限'
                )}
              </span>
            </div>

            <div className="telemetry-item">
              <span className="telemetry-label">根凭据 (stoken_v2) 有效期</span>
              <span className="telemetry-value">
                {account.credential.rootExpiresAt ? (
                  formatShanghaiDateTime(account.credential.rootExpiresAt)
                ) : (
                  <strong>根凭据有效期未知</strong>
                )}
              </span>
            </div>
          </div>

          {activeCredOp && (
            <div className="subtle-info-strip mt-3">
              <span>
                最近凭据操作 (<code>{activeCredOp.id.slice(0, 8)}...</code>)：类型{' '}
                <strong>
                  {activeCredOp.kind === 'check' ? '检查登录状态' : '刷新游戏凭据'}
                </strong>{' '}
                · 状态 <code>{activeCredOp.state}</code>
                {activeCredOp.error ? ` · 错误：${activeCredOp.error.message}` : ''}
              </span>
            </div>
          )}
        </div>
      </details>

      {deleteOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="account-remove-title"
          onKeyDown={event => { if (event.key === 'Escape' && !deleting) setDeleteOpen(false); }}>
          <div className="modal-card modal-card-sm">
            <div className="modal-header">
              <h2 id="account-remove-title" className="modal-title">删除「{account.remark || account.nickname}」？</h2>
            </div>
            <div className="modal-body">
              <p>面板会移除该账号的登录信息和自动签到计划。米哈游账号不受影响。</p>
              {deleteError && <p className="alert-banner alert-danger mt-3" role="alert">{deleteError}</p>}
            </div>
            <div className="modal-footer">
              <div className="footer-actions">
                <button type="button" className="btn btn-secondary" autoFocus disabled={deleting}
                  onClick={() => setDeleteOpen(false)}>取消</button>
                <button type="button" className="btn btn-danger" disabled={deleting}
                  onClick={() => void confirmDelete()}>{deleting ? '正在删除…' : '确认删除'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
