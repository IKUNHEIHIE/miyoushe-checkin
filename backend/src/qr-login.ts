import { Accounts } from './accounts.js';
import { Fault, id, iso } from './core.js';
import type { Credentials, Device } from './core.js';
import { MihoyoUpstream, NeedCaptcha, text, webCredentials } from './upstream.js';
import type { Api } from './core.js';

const passport = 'https://passport-api.miyoushe.com/account/ma-cn-passport/web/';

export type QrResult =
  | { state: 'waiting' | 'scanned' | 'expired' }
  | { state: 'confirmed'; credentials: Credentials };

export class WebQrUpstream extends MihoyoUpstream {
  private async requestQr(route: string, device: Device, body: object) {
    try {
      return await this.call(passport + route, 'POST', {
        'Content-Type': 'application/json', 'x-rpc-app_id': 'bll8iq97cem8',
        'x-rpc-client_type': '4', 'x-rpc-device_id': device.id, 'x-rpc-app_version': '2.116.0'
      }, body);
    } catch (error) {
      if (error instanceof NeedCaptcha) throw new Fault(422, 'CAPABILITY_UNAVAILABLE', '请先在米游社 App 完成账号验证，再重新生成二维码');
      throw error;
    }
  }

  async create(device: Device) {
    const { json } = await this.requestQr('createQRLogin', device, {});
    const data = this.ok(json), url = text(data.url), ticket = text(data.ticket);
    let link: URL;
    try { link = new URL(url); }
    catch { throw new Fault(502, 'UPSTREAM_ERROR', '官方二维码格式无效'); }
    if (link.origin !== 'https://user.mihoyo.com' || link.pathname !== '/login-platform/mobile.html' ||
        link.username || link.password || link.searchParams.get('token_types') !== '4' ||
        !link.searchParams.get('tk') || !ticket || ticket.length > 512) {
      throw new Fault(502, 'UPSTREAM_ERROR', '官方二维码格式无效');
    }
    return { url, ticket };
  }

  async poll(ticket: string, device: Device): Promise<QrResult> {
    const { json, response } = await this.requestQr('queryQRLoginStatus?' + new URLSearchParams({ ticket }), device, { ticket });
    if (json.retcode === -3501 || json.retcode === -3505) return { state: 'expired' };
    const data = this.ok(json);
    switch (text(data.status).toLowerCase()) {
      case 'created': case 'pending': return { state: 'waiting' };
      case 'scanned': case 'scannedwaitingconfirmation': return { state: 'scanned' };
      case 'expired': return { state: 'expired' };
      case 'confirmed': break;
      default: throw new Fault(502, 'UPSTREAM_ERROR', '官方返回了未知扫码状态');
    }

    return { state: 'confirmed', credentials: webCredentials(data, response, 'web_qr') };
  }
}

type Flow = { view: Api['QrLogin']; owner: string; device: Device; expires: number; ticket?: string; target?: string; pending?: Promise<Api['QrLogin']>; pollAfter: number };
type QrUpstream = Pick<WebQrUpstream, 'create' | 'poll'>;

export class QrLogins {
  private readonly flows = new Map<string, Flow>();
  constructor(private readonly accounts: Accounts, private readonly upstream: QrUpstream, private readonly verify: (credentials: Credentials, device: Device) => Promise<unknown>) {}
  async create(owner: string, target?: string) {
    if (target) this.accounts.requireIdle(target);
    const now = Date.now();
    for (const [key, flow] of this.flows) if (flow.expires <= now) this.flows.delete(key);
    if (this.flows.size >= 100) throw new Fault(429, 'RATE_LIMITED', '请稍后再生成二维码');
    this.accounts.store.limit('qr-login:' + owner, 8, 60000);
    const device = { id: id() }, { url, ticket } = await this.upstream.create(device);
    const expires = Date.now() + 180000;
    const view: Api['QrLogin'] = { id: id(), state: 'waiting', url, expiresAt: iso(expires), accountId: null };
    this.flows.set(view.id, { view, owner, device, ticket, target, expires, pollAfter: 0 });
    return { ...view };
  }
  async poll(owner: string, flowId: string): Promise<Api['QrLogin']> {
    const flow = this.flows.get(flowId);
    if (!flow || flow.owner !== owner) throw new Fault(404, 'NOT_FOUND', '没有找到扫码会话，请重新生成二维码');
    if (flow.view.state === 'completed') return { ...flow.view };
    if (flow.expires <= Date.now()) {
      this.expire(flow);
      return { ...flow.view };
    }
    if (flow.pending) return flow.pending;
    if (!flow.ticket || Date.now() < flow.pollAfter) return { ...flow.view };
    flow.pollAfter = Date.now() + 2000;
    const ticket = flow.ticket;
    flow.pending = this.advance(flow, ticket);
    try { return await flow.pending; }
    finally { flow.pending = undefined; }
  }
  private expire(flow: Flow) {
    flow.ticket = undefined;
    flow.view.state = 'expired';
    flow.view.url = null;
  }
  private async advance(flow: Flow, ticket: string): Promise<Api['QrLogin']> {
    const result = await this.upstream.poll(ticket, flow.device);
    if (flow.expires <= Date.now() || result.state === 'expired') this.expire(flow);
    else if (result.state === 'confirmed') {
      // A confirmed ticket is consumed once, including when the target account does not match.
      this.expire(flow);
      try { await this.verify(result.credentials, flow.device); }
      catch (error) {
        if (error instanceof NeedCaptcha) throw new Fault(422, 'CAPABILITY_UNAVAILABLE', '请先在米游社 App 完成账号验证，再重新扫码');
        throw error;
      }
      const account = this.accounts.bind('', flow.device, result.credentials, flow.target);
      flow.view.state = 'completed';
      flow.view.accountId = account.id;
    } else flow.view.state = result.state;
    return { ...flow.view };
  }
}
