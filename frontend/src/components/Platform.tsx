import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarDays } from 'lucide-react';
import { apiClient } from '../api/client';
import type { Dashboard } from '../types/openapi';

const preference = 'mys_platform';
const choices = { miyoushe: '米游社', taptap: 'TapTap' };
type Platform = keyof typeof choices;

export function usePlatform(): Platform {
  const [params] = useSearchParams();
  const requested = params.get('platform');
  if (params.has('runId') || params.has('accountId')) return 'miyoushe';
  if (requested === 'taptap' || requested === 'miyoushe') return requested;
  try { return localStorage.getItem(preference) === 'taptap' ? 'taptap' : 'miyoushe'; }
  catch { return 'miyoushe'; }
}

export function PlatformSwitch({ summary }: { summary?: Dashboard | null }) {
  const active = usePlatform();
  const [, setParams] = useSearchParams();
  const [status, setStatus] = useState<Dashboard>();
  useEffect(() => {
    try { localStorage.setItem(preference, active); } catch { /* URL still works. */ }
    if (summary !== undefined) return;
    let current = true;
    const load = async () => {
      try {
        const { data } = await apiClient.getDashboard();
        if (current) setStatus(data);
      } catch { /* A missing indicator must not block the page. */ }
    };
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60000);
    window.addEventListener('focus', load);
    return () => { current = false; clearInterval(timer); window.removeEventListener('focus', load); };
  }, [active, summary]);

  const dashboard = summary ?? status;
  return <div role="group" aria-label="签到平台" className="platform-switch">
    {Object.entries(choices).map(([platform, label]) => {
      const alert = active !== platform && (platform === 'taptap' ? dashboard?.tapNeedsAttention : dashboard?.mysNeedsAttention);
      return <button type="button" key={platform} aria-pressed={active === platform}
        onClick={() => { if (active !== platform) setParams({ platform }, { replace: true }); }}>
        {label}{alert && <span className="platform-dot" role="img" aria-label="有待处理的签到" title="有待处理的签到" />}
      </button>;
    })}
  </div>;
}

export function DailyBanner({ children }: { children: ReactNode }) {
  return <header className="lake-banner">
    <div className="today-date">
      <CalendarDays size={16} />
      {new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'long' }).format(Date.now())}
    </div>
    <h1>今日签到</h1>
    <div className="today-stats">{children}</div>
  </header>;
}
