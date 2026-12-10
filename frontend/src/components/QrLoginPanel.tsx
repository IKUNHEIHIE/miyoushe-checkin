import { useEffect, useState } from 'react';
import { apiClient, ApiClientError } from '../api/client';
import type { QrLogin } from '../types/openapi';

export function QrLoginPanel({ targetAccountId, onComplete }: {
  targetAccountId?: string;
  onComplete: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<QrLogin | null>(null);
  const [image, setImage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let canceled = false;
    let timer: ReturnType<typeof setTimeout>;
    setImage('');
    setView(null);
    setError('');

    function report(failure: unknown) {
      if (!canceled) setError(failure instanceof ApiClientError ? failure.message : '扫码暂时不可用，请重新生成二维码。');
    }

    async function poll(flowId: string) {
      try {
        const { data } = await apiClient.pollQrLogin(flowId);
        if (canceled) return;
        setView(data);
        if (data.state === 'completed') onComplete();
        else if (data.state !== 'expired') timer = setTimeout(() => void poll(flowId), 2500);
      } catch (failure) {
        report(failure);
      }
    }

    async function start() {
      try {
        const { data } = await apiClient.createQrLogin(targetAccountId);
        if (canceled || !data.url) return;
        const qr = await import('qrcode');
        const encoded = await qr.default.toDataURL(data.url, { width: 288, margin: 4 });
        if (canceled) return;
        setView(data);
        setImage(encoded);
        timer = setTimeout(() => void poll(data.id), 2500);
      } catch (failure) {
        report(failure);
      }
    }
    // Defer one turn so React's development remount does not create two tickets.
    timer = setTimeout(() => void start(), 0);
    return () => { canceled = true; clearTimeout(timer); };
  }, [attempt, onComplete, targetAccountId]);

  const needsNewCode = Boolean(error || view?.state === 'expired');
  return (
    <section className="form-stack" aria-label="米游社 App 扫码登录">
      <p>在米游社 App 的「我的」页面，点击左上角扫一扫，扫码后在 App 内确认。</p>
      <p className="form-hint">扫码登录用于游戏签到福利，例如原神、星穹铁道和绝区零。</p>
      {image && !needsNewCode && <img src={image} width={288} height={288} style={{ display: 'block', maxWidth: '100%', height: 'auto', margin: '0 auto' }} alt="米游社 App 登录二维码" />}
      <p role={error ? 'alert' : 'status'}>{
        error || (view?.state === 'expired' ? '二维码已过期。' : view?.state === 'scanned' ? '已扫码，请在 App 内确认登录。' : image ? '等待扫码…' : '正在生成二维码…')
      }</p>
      {needsNewCode && <button type="button" className="btn btn-primary" onClick={() => setAttempt(value => value + 1)}>重新生成二维码</button>}
    </section>
  );
}
