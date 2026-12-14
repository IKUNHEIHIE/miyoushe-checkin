import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import { useApp } from '../context/AppContext';
import type { Account, Run } from '../types/openapi';
import { shanghaiDay } from '../utils/format';

export function communityVerification(run: Run | null) {
  if (!run || run.businessDate !== shanghaiDay()) return null;
  const step = run.steps.find(s => s.taskKind === 'community_sign');
  if (step?.state === 'awaiting_verification' && run.state === 'awaiting_verification' && run.challengeId) return 'pending';
  if (step?.state === 'failed' && run.error?.code === 'CHALLENGE_EXPIRED') return 'expired';
  return null;
}

type Props = {
  account: Account;
  run: Run | null;
  disabled?: boolean;
  refresh: () => void;
};

export function CommunitySignButton({ account, run, disabled, refresh }: Props) {
  const { enqueueChallenge, pushToast } = useApp();
  const [starting, setStarting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  const verification = communityVerification(run);

  useEffect(() => () => {
    generation.current++;
    clearTimeout(timer.current);
  }, [account.id]);

  async function start() {
    if (starting) return;
    const current = ++generation.current;
    setStarting(true);
    const failure = (error: unknown) => {
      if (current !== generation.current) return;
      setStarting(false);
      pushToast({ type: 'error', title: '社区签到未完成', message: error instanceof Error ? error.message : '请稍后重试' });
      refresh();
    };
    const follow = (result: Run) => {
      if (current !== generation.current) return;
      if (result.state === 'queued' || result.state === 'running') {
        timer.current = setTimeout(() => {
          void apiClient.getRun(result.id).then(response => follow(response.data)).catch(failure);
        }, 1500);
        return;
      }
      setStarting(false);
      if (result.state === 'awaiting_verification' && result.challengeId) {
        enqueueChallenge({
          challengeId: result.challengeId,
          contextLabel: account.remark || account.nickname,
          onAccepted: refresh,
          onDismissed: refresh
        });
      } else {
        const step = result.steps.find(s => s.taskKind === 'community_sign');
        const done = step?.state === 'already_completed' || step?.state === 'succeeded';
        pushToast({ type: done ? 'success' : 'error', title: done ? '社区签到完成' : '社区签到未完成', message: step?.message ?? result.error?.message });
      }
      refresh();
    };
    try {
      if (verification === 'pending' && run) {
        const latest = await apiClient.getRun(run.id);
        if (communityVerification(latest.data) !== 'expired') return follow(latest.data);
      }
      const response = await apiClient.createAccountRun(account.id, {
        communityIds: account.communityIds, taskKinds: ['community_sign'], gameRoleIds: []
      });
      follow(response.data);
    } catch (error) { failure(error); }
  }

  return (
    <button type="button" className={verification ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
      disabled={disabled || starting} onClick={() => void start()}>
      {starting ? '正在查询打卡结果…' : verification === 'pending' ? '完成社区验证' : verification === 'expired' ? '重新验证并打卡' : '立即打卡领米游币'}
    </button>
  );
}
