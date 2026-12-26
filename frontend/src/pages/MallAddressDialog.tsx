import { useEffect, useRef, useState } from 'react';
import { ExternalLink, MapPin, X } from 'lucide-react';

// The official page handles the session, address form and verification on its own origin.
const addressPage = 'https://user.mihoyo.com/address-management-m.html';
const loginPage = 'https://user.mihoyo.com/#/login';

export function MallAddressDialog({ account, onClose, onRefresh }: {
  account: string;
  onClose: () => void;
  onRefresh?: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [login, setLogin] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const url = login ? loginPage : addressPage;
  useEffect(() => {
    const el = dialog.current;
    if (el?.showModal) el.showModal();
    else el?.setAttribute('open', '');
    return () => el?.close?.();
  }, []);

  async function finish() {
    setPending(true);
    setError('');
    try {
      await onRefresh?.();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '地址刷新失败，请稍后重试');
      setPending(false);
    }
  }

  return <dialog className="mall-address" ref={dialog} aria-label="添加收货地址"
    onCancel={e => { e.preventDefault(); if (!pending) onClose(); }}>
    <header className="mall-top">
      <MapPin size={18} /><h2>添加收货地址</h2>
      <a href={url} target="_blank" rel="noreferrer">新窗口打开 <ExternalLink size={14} /></a>
      <button disabled={pending} className="icon-btn" aria-label="关闭地址管理" onClick={onClose}><X size={18} /></button>
    </header>
    <p>请使用与「{account}」相同的米哈游通行证。{login ? '登录后点下方「返回地址管理」。' : '在官方页面点「添加新地址」，填写后保存。'}</p>
    <iframe key={url} title="米哈游通行证" src={url} referrerPolicy="no-referrer"
      sandbox="allow-forms allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox" />
    {error && <p role="alert" className="text-crimson">{error}</p>}
    <footer>
      {!login && <button className="btn btn-secondary btn-sm" disabled={pending}
        onClick={() => { setError(''); setLogin(true); }}>登录米哈游通行证</button>}
      {login ? <button className="btn btn-primary" onClick={() => setLogin(false)}>返回地址管理</button> :
        <button className="btn btn-primary" disabled={pending} onClick={finish}>
          {pending ? '正在刷新…' : onRefresh ? '已保存，刷新地址' : '完成'}
        </button>}
    </footer>
  </dialog>;
}
