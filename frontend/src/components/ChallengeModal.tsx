import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ShieldAlert, RefreshCw, X, Play, AlertTriangle, Clock } from 'lucide-react';
import { apiClient, ApiClientError } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  type Challenge,
  CHALLENGE_OWNER_LABELS,
  CHALLENGE_PURPOSE_LABELS,
  type ChallengeSubmission
} from '../types/openapi';
import {
  formatRemainingDuration,
  generateIdempotencyKey,
  getNowMs,
  getRemainingSeconds
} from '../utils/format';

// Fixed allowlisted official Geetest script URLs — never execute arbitrary script URLs from backend
const OFFICIAL_GT4_SCRIPT_URL = 'https://static.geetest.com/v4/gt4.js';
const OFFICIAL_GT3_SCRIPT_URL = 'https://static.geetest.com/static/tools/gt.js';

interface Gt4CaptchaObj {
  onReady: (cb: () => void) => Gt4CaptchaObj;
  onSuccess: (cb: () => void) => Gt4CaptchaObj;
  onError: (cb: (err: unknown) => void) => Gt4CaptchaObj;
  onClose: (cb: () => void) => Gt4CaptchaObj;
  showCaptcha: () => void;
  getValidate: () => {
    lot_number: string;
    captcha_output: string;
    pass_token: string;
    gen_time: string;
    captcha_id?: string;
  } | false;
  destroy?: () => void;
}

interface Gt3CaptchaObj {
  onReady: (cb: () => void) => void;
  onSuccess: (cb: () => void) => void;
  onError: (cb: () => void) => void;
  onClose: (cb: () => void) => void;
  verify: () => void;
  getValidate: () => {
    geetest_challenge: string;
    geetest_validate: string;
    geetest_seccode: string;
  } | false;
  destroy?: () => void;
}

declare global {
  interface Window {
    initGeetest4?: (
      config: Record<string, unknown>,
      callback: (captchaObj: Gt4CaptchaObj) => void
    ) => void;
    initGeetest?: (
      config: Record<string, unknown>,
      callback: (captchaObj: Gt3CaptchaObj) => void
    ) => void;
  }
}

function loadAllowlistedScript(allowedUrl: string): Promise<void> {
  if (allowedUrl !== OFFICIAL_GT4_SCRIPT_URL && allowedUrl !== OFFICIAL_GT3_SCRIPT_URL) {
    return Promise.reject(new Error('禁止加载非官方白名单脚本地址'));
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${allowedUrl}"]`);
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = allowedUrl;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error('OFFICIAL_SDK_LOAD_ERROR'));
    };
    document.head.appendChild(script);
  });
}

type UiNoticeKind =
  | null
  | 'sdk_error'
  | 'user_canceled'
  | 'upstream_rejected'
  | 'session_expired'
  | 'unsupported_version';

export const ChallengeModal: React.FC = () => {
  const {
    capabilities,
    activeChallenge,
    queuedChallengesCount,
    closeActiveChallenge,
    updateActiveChallengeId,
    pushToast
  } = useApp();

  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [renewing, setRenewing] = useState<boolean>(false);
  const [sdkReady, setSdkReady] = useState<boolean>(false);
  const [noticeKind, setNoticeKind] = useState<UiNoticeKind>(null);
  const [errorDetailText, setErrorDetailText] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => getNowMs());

  const submitIdempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const renewIdempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const captchaInstanceRef = useRef<Gt4CaptchaObj | Gt3CaptchaObj | null>(null);

  const destroySdkInstance = useCallback(() => {
    if (captchaInstanceRef.current && typeof captchaInstanceRef.current.destroy === 'function') {
      try {
        captchaInstanceRef.current.destroy();
      } catch {
        // Ignore cleanup error
      }
    }
    captchaInstanceRef.current = null;
    setSdkReady(false);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(getNowMs());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const fetchChallengeConfig = useCallback(
    async (challengeId: string) => {
      setLoading(true);
      setChallenge(null);
      setNoticeKind(null);
      setErrorDetailText(null);
      destroySdkInstance();
      submitIdempotencyKeyRef.current = generateIdempotencyKey();

      try {
        const res = await apiClient.getChallenge(challengeId);
        const data = res.data;
        setChallenge(data);

        // Check expiration or failed state
        if (data.state === 'expired' || getRemainingSeconds(data.expiresAt) <= 0) {
          setNoticeKind('session_expired');
          return;
        }
        if (data.state === 'failed') {
          setNoticeKind('upstream_rejected');
          return;
        }

        // Check capabilities for version support
        const supportedVersions = capabilities?.captchaVersions ?? ['gt4'];
        if (!supportedVersions.includes(data.version)) {
          setNoticeKind('unsupported_version');
          return;
        }
      } catch (err) {
        if (err instanceof ApiClientError) {
          if (err.code === 'CHALLENGE_EXPIRED' || err.status === 410) {
            setNoticeKind('session_expired');
            setErrorDetailText(err.message);
          } else if (err.code === 'CHALLENGE_UNSUPPORTED') {
            setNoticeKind('unsupported_version');
            setErrorDetailText(err.message);
          } else {
            setErrorDetailText(`${err.message} (RequestId: ${err.requestId})`);
          }
        }
      } finally {
        setLoading(false);
      }
    },
    [capabilities?.captchaVersions, destroySdkInstance]
  );

  useEffect(() => {
    if (activeChallenge?.challengeId) {
      if (challenge?.id !== activeChallenge.challengeId) {
        void fetchChallengeConfig(activeChallenge.challengeId);
      }
    } else {
      setChallenge(null);
      destroySdkInstance();
    }
  }, [activeChallenge?.challengeId, challenge?.id, fetchChallengeConfig, destroySdkInstance]);

  useEffect(() => {
    return () => {
      destroySdkInstance();
    };
  }, [destroySdkInstance]);

  const handleSubmitValidation = useCallback(
    async (submission: ChallengeSubmission) => {
      if (!challenge || submitting) return;
      setSubmitting(true);
      setNoticeKind(null);
      setErrorDetailText(null);

      try {
        const res = await apiClient.submitChallenge(
          challenge.id,
          submission,
          submitIdempotencyKeyRef.current
        );
        destroySdkInstance();
        pushToast({
          type: 'info',
          title: '验证已提交',
          message: '请查看对应任务的最新结果。'
        });
        activeChallenge?.onAccepted?.(res.data);
        closeActiveChallenge(true);
      } catch (err) {
        // Generate a fresh idempotency key for subsequent attempts
        submitIdempotencyKeyRef.current = generateIdempotencyKey();
        destroySdkInstance();
        if (err instanceof ApiClientError) {
          if (err.code === 'CHALLENGE_FAILED') {
            setNoticeKind('upstream_rejected');
            setErrorDetailText(
              `${err.message}${err.details?.upstreamRetcode ? ` (上游返回码: ${err.details.upstreamRetcode})` : ''}`
            );
          } else if (err.code === 'CHALLENGE_EXPIRED' || err.status === 410) {
            setNoticeKind('session_expired');
            setErrorDetailText(err.message);
          } else if (err.code === 'CHALLENGE_UNSUPPORTED' || err.code === 'CAPABILITY_UNAVAILABLE') {
            setNoticeKind('unsupported_version');
            setErrorDetailText(err.message);
          } else {
            setErrorDetailText(`${err.message} (RequestId: ${err.requestId})`);
          }
        } else {
          setErrorDetailText('提交验证结果失败，请检查网络或更新验证会话');
        }
      } finally {
        setSubmitting(false);
      }
    },
    [activeChallenge, challenge, closeActiveChallenge, destroySdkInstance, pushToast, submitting]
  );

  // Load only the allowlisted official verification component.
  const initRealOfficialSdk = useCallback(async () => {
    if (!challenge) return;
    if (challenge.config.captchaId.startsWith('mock-')) {
      setNoticeKind('sdk_error');
      setErrorDetailText('验证配置无效，请更新验证会话后重试。');
      return;
    }

    setNoticeKind(null);
    setErrorDetailText(null);
    destroySdkInstance();

    try {
      if (challenge.version === 'gt4') {
        await loadAllowlistedScript(OFFICIAL_GT4_SCRIPT_URL);
        if (typeof window.initGeetest4 !== 'function') {
          throw new Error('OFFICIAL_SDK_LOAD_ERROR');
        }
        const gt4InitConfig: Record<string, unknown> = {
          captchaId: challenge.config.captchaId,
          product: 'bind',
          language: challenge.config.language || 'zho'
        };
        if (challenge.config.riskType) {
          gt4InitConfig.riskType = challenge.config.riskType;
        }
        if (challenge.config.userInfo) {
          gt4InitConfig.userInfo = challenge.config.userInfo;
        }
        window.initGeetest4(gt4InitConfig, (captchaObj) => {
          captchaInstanceRef.current = captchaObj;
          captchaObj
            .onReady(() => {
              setSdkReady(true);
            })
            .onSuccess(() => {
              const result = captchaObj.getValidate();
              if (result) {
                void handleSubmitValidation({
                  version: 'gt4',
                  result: {
                    lot_number: String(result.lot_number),
                    captcha_output: String(result.captcha_output),
                    pass_token: String(result.pass_token),
                    gen_time: String(result.gen_time),
                    ...(result.captcha_id ? { captcha_id: String(result.captcha_id) } : {})
                  }
                });
              }
            })
            .onClose(() => {
              // User closed the Geetest popup without completing: NOT a verification failure!
              setNoticeKind('user_canceled');
            })
            .onError(() => {
              setNoticeKind('sdk_error');
              setErrorDetailText('极验 v4 官方组件运行异常，请点击重试加载或更新验证会话。');
            });
        });
      } else if (challenge.version === 'gt3') {
        const supported = capabilities?.captchaVersions ?? [];
        if (!supported.includes('gt3')) {
          setNoticeKind('unsupported_version');
          return;
        }
        await loadAllowlistedScript(OFFICIAL_GT3_SCRIPT_URL);
        if (typeof window.initGeetest !== 'function' || !challenge.config.challenge) {
          throw new Error('OFFICIAL_SDK_LOAD_ERROR');
        }
        window.initGeetest(
          {
            gt: challenge.config.captchaId,
            challenge: challenge.config.challenge,
            offline: challenge.config.offline,
            new_captcha: challenge.config.newCaptcha ?? true,
            product: 'bind',
            lang: 'zh-cn'
          },
          (captchaObj) => {
            captchaInstanceRef.current = captchaObj;
            captchaObj.onReady(() => {
              setSdkReady(true);
            });
            captchaObj.onSuccess(() => {
              const res = captchaObj.getValidate();
              if (res) {
                void handleSubmitValidation({
                  version: 'gt3',
                  result: {
                    geetest_challenge: String(res.geetest_challenge),
                    geetest_validate: String(res.geetest_validate),
                    geetest_seccode: String(res.geetest_seccode)
                  }
                });
              }
            });
            captchaObj.onClose(() => {
              setNoticeKind('user_canceled');
            });
            captchaObj.onError(() => {
              setNoticeKind('sdk_error');
            });
          }
        );
      }
    } catch {
      setNoticeKind('sdk_error');
      setErrorDetailText('无法从官方地址加载极验 SDK 脚本，请检查网络连接或广告拦截插件设置。');
    }
  }, [capabilities?.captchaVersions, challenge, destroySdkInstance, handleSubmitValidation]);

  useEffect(() => {
    if (
      challenge &&
      !submitting && !renewing && challenge.state === 'pending' &&
      noticeKind === null
    ) {
      void initRealOfficialSdk();
    }
  }, [challenge, initRealOfficialSdk, noticeKind, submitting, renewing]);

  const handleRenewSession = async () => {
    if (!challenge || renewing) return;
    setRenewing(true);
    destroySdkInstance();
    setNoticeKind(null);
    setErrorDetailText(null);

    try {
      const res = await apiClient.renewChallenge(challenge.id, renewIdempotencyKeyRef.current);
      // Generate fresh idempotency keys for the new challenge session
      renewIdempotencyKeyRef.current = generateIdempotencyKey();
      submitIdempotencyKeyRef.current = generateIdempotencyKey();
      setChallenge(res.data);
      updateActiveChallengeId(res.data.id);
      pushToast({
        type: 'success',
        title: '已更新验证会话',
        message: '可以重新验证了。'
      });
    } catch (err) {
      renewIdempotencyKeyRef.current = generateIdempotencyKey();
      if (err instanceof ApiClientError) {
        if (err.code === 'CHALLENGE_EXPIRED' || err.status === 410) {
          setNoticeKind('session_expired');
          setErrorDetailText(
            `${err.message} — 官方验证会话剩余窗口已彻底过期 (HTTP 410)，请关闭此窗口并重新发起短信发送或任务操作。`
          );
        } else {
          setErrorDetailText(`${err.message} (RequestId: ${err.requestId})`);
        }
      } else {
        setErrorDetailText('更新验证会话失败，请稍后重试');
      }
    } finally {
      setRenewing(false);
    }
  };

  if (!activeChallenge) return null;

  const remainingSec = challenge ? getRemainingSeconds(challenge.expiresAt, nowMs) : 0;
  const isExpired = noticeKind === 'session_expired' || !!challenge && (challenge.state === 'expired' || remainingSec <= 0);
  const requiresRenew =
    isExpired ||
    challenge?.state === 'failed' ||
    noticeKind === 'upstream_rejected';
  const dismiss = () => {
    if (isExpired) activeChallenge.onDismissed?.();
    closeActiveChallenge(isExpired);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="challenge-modal-title"
    >
      <div className="modal-card modal-card-md">
        <div className="modal-header">
          <div>
            <div className="eyebrow-row">
              {queuedChallengesCount > 1 && (
                <span className="badge badge-slate">
                  队列中还有 {queuedChallengesCount - 1} 项待验证
                </span>
              )}
            </div>
            <h2 id="challenge-modal-title" className="modal-title">
              {challenge
                ? CHALLENGE_PURPOSE_LABELS[challenge.purpose] || '需要你手动完成人机验证'
                : loading ? '正在加载验证…' : '人工验证'}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={dismiss}
            aria-label="暂不验证并关闭窗口"
            title="仅关闭弹窗，关联操作保持等待状态，可稍后点击继续验证"
          >
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {loading && (
            <div className="state-box">
              <RefreshCw className="spin" size={20} />
              <span>正在准备验证…</span>
            </div>
          )}

          {!loading && (isExpired || !challenge) && (
            <div className="alert-banner alert-warning" role="alert">
              <Clock size={18} />
              <div>
                <strong>{isExpired ? '本次验证已过期' : '无法加载验证'}</strong>
                <p>{isExpired ? '请关闭窗口。社区签到可在签到首页重新验证并打卡，其他操作请重新发起。' : errorDetailText}</p>
              </div>
            </div>
          )}
          {!loading && challenge && !isExpired && (
            <>
              <div className="verification-meta">
                <span>{activeChallenge.contextLabel || CHALLENGE_OWNER_LABELS[challenge.ownerType]}</span>
                <Clock size={15} /> 剩余 {formatRemainingDuration(challenge.expiresAt, nowMs)}
              </div>

              {/* Distinct feedback banners for SDK error, user cancel, upstream reject, session expired, unsupported */}
              {noticeKind === 'user_canceled' && (
                <div className="alert-banner alert-info" role="status">
                  <AlertTriangle size={18} />
                  <div>
                    验证窗口已关闭，可再次点击下方按钮继续。
                  </div>
                </div>
              )}

              {noticeKind === 'sdk_error' && (
                <div className="alert-banner alert-warning" role="alert">
                  <ShieldAlert size={18} />
                  <div>
                    <strong>官方验证组件 (SDK) 加载失败</strong>
                    <p>{errorDetailText || '未能加载极验官方脚本，请检查网络或浏览器拦截规则后重试。'}</p>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm mt-2"
                        onClick={() => void initRealOfficialSdk()}
                      >
                        <RefreshCw size={14} /> 重新加载官方组件
                      </button>

                  </div>
                </div>
              )}

              {noticeKind === 'upstream_rejected' && (
                <div className="alert-banner alert-danger" role="alert">
                  <ShieldAlert size={18} />
                  <div>
                    <strong>验证未通过</strong>
                    <p>{errorDetailText || '请更新验证会话后重试。'}</p>
                  </div>
                </div>
              )}

              {noticeKind === 'unsupported_version' && (
                <div className="alert-banner alert-danger" role="alert">
                  <ShieldAlert size={18} />
                  <div>
                    暂时无法加载此类验证，请在米游社 App 中完成。
                  </div>
                </div>
              )}

              {errorDetailText && !noticeKind && (
                <div className="alert-banner alert-danger" role="alert">
                  <ShieldAlert size={18} />
                  <div>
                    <strong>验证请求提示</strong>
                    <p>{errorDetailText}</p>
                  </div>
                </div>
              )}

              {/* Renewal UI when failed or expired */}
              {requiresRenew && noticeKind !== 'unsupported_version' && (
                <div className="verification-stage-card renew-stage">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={renewing}
                    onClick={() => void handleRenewSession()}
                  >
                    <RefreshCw size={16} className={renewing ? 'spin' : ''} />
                    {renewing ? '正在生成新验证会话...' : '更新验证会话'}
                  </button>
                </div>
              )}

              {/* Active Verification Stage */}
              {!requiresRenew && noticeKind !== 'unsupported_version' && (
                <>

                    <div className="verification-stage-card">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!sdkReady || submitting}
                        onClick={() => {
                          setNoticeKind(null);
                          const inst = captchaInstanceRef.current;
                          if (!inst) return;
                          if ('showCaptcha' in inst) {
                            inst.showCaptcha();
                          } else if ('verify' in inst) {
                            inst.verify();
                          }
                        }}
                      >
                        <Play size={16} />
                        {submitting
                          ? '正在提交验证结果...'
                          : sdkReady
                            ? '点击开始手动验证'
                            : '正在加载验证…'}
                      </button>
                    </div>

                </>
              )}
            </>
          )}
        </div>

        <div className="modal-footer">
          <span className="footer-note">
            {!isExpired && '关闭后可在有效期内继续验证。'}
          </span>
          <div className="footer-actions">
            {challenge && !requiresRenew && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={renewing || submitting}
                onClick={() => void handleRenewSession()}
              >
                <RefreshCw size={14} className={renewing ? 'spin' : ''} /> 换一题
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              onClick={dismiss}
            >
              {isExpired ? '关闭' : '稍后处理'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
