import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LogIn, Lock, User, AlertTriangle, Eye, EyeOff } from 'lucide-react';
import { apiClient, ApiClientError } from '../api/client';
import { Brand } from '../components/Brand';
import { useApp } from '../context/AppContext';

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    setSessionData,
    setInitializedState
  } = useApp();

  const [username, setUsername] = useState('');
  const [visible, setVisible] = useState(false);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorInfo, setErrorInfo] = useState<{
    code?: string;
    message: string;
    requestId?: string;
  } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;

    setSubmitting(true);
    setErrorInfo(null);
    try {
      const res = await apiClient.loginAdmin({
        username: username.trim(),
        password
      });
      setSessionData(res.data);
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'SETUP_REQUIRED') {
          setInitializedState(false);
          navigate('/setup', { replace: true });
          return;
        }
        setErrorInfo({
          code: err.code,
          message: err.message,
          requestId: err.requestId
        });
      } else {
        setErrorInfo({
          message: '登录请求异常，请检查网络连接'
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-page-layout auth-landscape">
      <section className="auth-card">
        <Brand />
        <div className="auth-card-header">
          <h1 className="auth-title">欢迎回来</h1>
          <p className="auth-subtitle">登录管理面板，查看今天的签到和奖励。</p>
        </div>

        {errorInfo && (
          <div className="alert-banner alert-danger mb-4" role="alert">
            <AlertTriangle size={18} />
            <div>
              <strong>登录未通过 {errorInfo.code ? `(${errorInfo.code})` : ''}</strong>
              <p>{errorInfo.message}</p>
              {errorInfo.requestId && (
                <div className="mono text-xs mt-1">RequestId: {errorInfo.requestId}</div>
              )}
            </div>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="form-stack">
          <div className="form-group">
            <label htmlFor="admin-username-input" className="form-label">
              管理员用户名
            </label>
            <div className="input-icon-wrap">
              <User size={16} className="input-icon" />
              <input
                id="admin-username-input"
                type="text"
                autoComplete="username"
                className="form-input"
                placeholder="输入用户名"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="admin-password-input" className="form-label">
              管理员密码
            </label>
            <div className="input-icon-wrap">
              <Lock size={16} className="input-icon" />
              <input
                id="admin-password-input"
                type={visible ? 'text' : 'password'}
                autoComplete="current-password"
                className="form-input"
                placeholder="输入密码"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button className="icon-btn reveal" type="button" aria-label={visible ? '隐藏密码' : '显示密码'}
                onClick={() => setVisible(value => !value)}>
                {visible ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-full mt-2"
            disabled={submitting || !username.trim() || !password}
          >
            <LogIn size={16} />
            {submitting ? '登录中…' : '登录面板'}
          </button>
        </form>
      </section>
    </main>
  );
};
