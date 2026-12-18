import React, { useLayoutEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Ticket,
  Activity,
  Settings,
  LogOut,
  ShieldAlert,
  Users,
  X,
  CheckCircle2,
  AlertTriangle,
  Info,
  Smartphone
} from 'lucide-react';
import { apiClient } from '../api/client';
import { Brand } from './Brand';
import { useApp } from '../context/AppContext';

export const Layout: React.FC = () => {
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();

  useLayoutEffect(() => {
    if (!hash && window.scrollY) window.scrollTo(0, 0);
  }, [pathname, hash]);

  const {
    session,
    setSessionData,
    toasts,
    dismissToast,
    openRecoverFlow,
    savedRecoverableFlowId,
    setSavedRecoverableFlowId,
    deferredChallengeIds,
    enqueueChallenge
  } = useApp();

  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await apiClient.logoutAdmin();
    } catch {
      // Clear local session regardless
    } finally {
      setSessionData(null);
      setLoggingOut(false);
      navigate('/login');
    }
  };

  return (
    <div className="console-shell">
      <header className="site-header">
        <div className="site-bar">
          <Link to="/" className="brand-link"><Brand /></Link>
          <nav className="site-nav" aria-label="主导航">
            <NavLink to="/" end><LayoutDashboard />签到首页</NavLink>
            <NavLink to="/accounts"><Users />账号管理</NavLink>
            <NavLink to="/taptap"><Ticket />TapTap</NavLink>
            <NavLink to="/runs"><Activity />签到记录</NavLink>
            <NavLink to="/settings"><Settings />系统设置</NavLink>
          </nav>
          {session && (
            <div className="admin-badge">
              <div className="admin-avatar" aria-hidden="true">{session.admin.username.slice(0, 1).toUpperCase()}</div>
              <strong>{session.admin.username}</strong>
              <button type="button" className="icon-btn" onClick={() => void handleLogout()}
                disabled={loggingOut} aria-label="退出管理员登录" title="退出登录">
                <LogOut size={17} />
              </button>
            </div>
          )}
        </div>
      </header>
      <div className="console-main">
        {/* Global Actionable Banners: Deferred Human Verification & Unfinished Login Flow Recovery */}
        {deferredChallengeIds.length > 0 && (
          <div className="global-action-strip strip-amber" role="region" aria-label="待完成人工验证提醒">
            <div className="strip-content">
              <ShieldAlert size={18} />
              <span>
                当前有 <strong>{deferredChallengeIds.length}</strong> 项操作正在等待你手动完成人机验证
                {deferredChallengeIds[0].contextLabel ? `（${deferredChallengeIds[0].contextLabel}）` : ''}
                。
              </span>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                const next = deferredChallengeIds[0];
                if (next) {
                  enqueueChallenge({
                    challengeId: next.challengeId,
                    contextLabel: next.contextLabel
                  });
                }
              }}
            >
              继续人工验证
            </button>
          </div>
        )}

        {savedRecoverableFlowId && (
          <div className="global-action-strip strip-cobalt" role="region" aria-label="恢复未完成登录流程">
            <div className="strip-content">
              <Smartphone size={18} />
              <span>
                有一个账号还没完成短信登录。
              </span>
            </div>
            <div className="button-row">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => openRecoverFlow(savedRecoverableFlowId)}
              >
                继续登录
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSavedRecoverableFlowId(null)}
              >
                忽略
              </button>
            </div>
          </div>
        )}

        <main className="console-workspace">
          <Outlet />
        </main>
      </div>

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="toast-stack" role="region" aria-label="系统通知">
          {toasts.map((t) => (
            <div key={t.id} className={`toast-card toast-${t.type}`}>
              <div className="toast-icon">
                {t.type === 'success' && <CheckCircle2 size={18} />}
                {t.type === 'warning' && <AlertTriangle size={18} />}
                {t.type === 'error' && <ShieldAlert size={18} />}
                {t.type === 'info' && <Info size={18} />}
              </div>
              <div className="toast-body">
                <div className="toast-title">{t.title}</div>
                {t.message && <div className="toast-message">{t.message}</div>}
                {t.requestId && <div className="toast-reqid mono">RequestId: {t.requestId}</div>}
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => dismissToast(t.id)}
                aria-label="关闭通知"
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
