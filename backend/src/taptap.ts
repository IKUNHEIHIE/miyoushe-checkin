import { day, Fault, hash, id, iso, type Api } from './core.js';
import type { Accounts } from './accounts.js';
import type { TapBrowser, TapGift, TapPage, TapSession } from './taptap-web.js';

type TapRecord = Api['TapRecord'];
type Status = Pick<Api['TapPanel'], 'activity' | 'url' | 'duration' | 'days' | 'total' | 'message' | 'checkedAt'> &
  { signedOn?: string; attemptedOn?: string; enabled: boolean; pending?: string; retryAt?: number; lastResult?: TapRecord['state'] };
type Login = Awaited<ReturnType<TapBrowser['login']>> & { id: string; owner: string; expires: number; timer: NodeJS.Timeout };
const initial = (): Status => ({ activity: null, url: null, duration: null, days: 0, total: 0, checkedAt: null, message: '', enabled: false });

export class TapTap {
  private timer?: NodeJS.Timeout;
  private work?: Promise<void>;
  private login?: Login;
  private loggingIn = false;
  constructor(private accounts: Accounts, private web: TapBrowser) {
    const s = this.status();
    // Older installations only kept the most recent status, without a trigger or gift count.
    if (s.checkedAt && !s.lastResult) this.record(s, 'snapshot', 'snapshot', null);
  }
  private get store() { return this.accounts.store; }
  private status() { return this.store.get<Status>('tap', 'status') ?? initial(); }
  private save(s: Status) { this.store.put('tap', 'status', s); }
  private connected() { return !!this.store.get('tap', 'session'); }
  needsAttention() {
    const s = this.status();
    return !!s.pending || s.lastResult === 'failed' || s.lastResult === 'pending' ||
      (!!s.checkedAt && !this.connected());
  }
  private record(s: Status, source: TapRecord['source'], state: TapRecord['state'], gained: number | null) {
    const record: TapRecord = { id: id(), source, state, gained, checkedAt: s.checkedAt!,
      activity: s.activity, days: s.days, total: s.total, message: s.message };
    this.store.tx(() => {
      this.save({ ...s, lastResult: state });
      this.store.put('tap_record', record.id, record, record.checkedAt);
    });
  }
  private setSession(session: TapSession) { this.store.put('tap', 'session', this.store.vault.seal(session, 'tap-session')); }
  private idle() {
    if (this.work || this.loggingIn) throw new Fault(409, 'ACCOUNT_BUSY', 'TapTap 正在处理请求，请稍后再试。');
  }

  panel(): Api['TapPanel'] {
    const { activity, url, duration, days, total, message, checkedAt, signedOn, enabled } = this.status();
    const codes = this.store.all<{id:string; value:string}>('tap_code')
      .map(row => {
        const record = this.store.vault.open<Api['TapCode']>(row.value, 'tap-code:' + row.id);
        record.source ??= record.title === '手动收录' ? 'manual' : 'daily';
        return record;
      });
    return { connected: this.connected(), enabled, paused: this.accounts.settings().pauseScheduler, busy: !!this.work,
      activity, url, duration, days, total, message, checkedAt, signed: signedOn === day(), codes };
  }

  private storeCode(record: Api['TapCode']) {
    this.store.put('tap_code', record.id, { id: record.id, value: this.store.vault.seal(record, 'tap-code:' + record.id) });
  }
  private collect(gift: TapGift, activity: string, source: Api['TapCode']['source'] = 'daily') {
    const index = this.store.vault.mac('tap-code-index', gift.code.toUpperCase());
    const existing = this.store.get<string>('tap_seen', index);
    if (existing) {
      if (source === 'version') {
        const row = this.store.get<{ value: string }>('tap_code', existing);
        if (row) {
          const old = this.store.vault.open<Api['TapCode']>(row.value, 'tap-code:' + existing);
          if (old.source !== 'version') this.storeCode({ ...old, ...gift, activity, source });
        }
      }
      return false;
    }
    this.store.tx(() => {
      const record = { ...gift, id: id(), activity, source, receivedAt: iso(), used: false };
      this.storeCode(record);
      this.store.put('tap_seen', index, record.id);
    });
    return true;
  }
  add(code: string) {
    if (!this.collect({ code, title: '手动收录', expiresAt: null }, '原神', 'manual'))
      throw new Fault(409, 'VERSION_CONFLICT', '这个兑换码已经保存过了。');
    return this.panel();
  }
  mark(key: string, used: boolean) {
    const record = this.panel().codes.find(c => c.id === key);
    if (!record) throw new Fault(404, 'NOT_FOUND', '兑换码不存在。');
    this.storeCode({ ...record, used }); return this.panel();
  }
  schedule(enabled: boolean) {
    this.idle();
    if (!this.connected()) throw new Fault(409, 'ACCOUNT_REAUTH_REQUIRED', '请先扫码登录 TapTap。');
    this.save({ ...this.status(), enabled });
    return this.panel();
  }
  disconnect() {
    this.idle();
    this.endLogin();
    this.store.remove('tap','session');
    this.save(initial());
    return this.panel();
  }
  private endLogin() {
    const flow = this.login;
    if (!flow) return;
    this.login = undefined;
    clearTimeout(flow.timer);
    void flow.close().catch(() => {});
  }
  async create(owner: string): Promise<Api['TapLogin']> {
    this.idle();
    if (this.connected()) throw new Fault(409, 'ACCOUNT_EXISTS', '请先退出当前 TapTap 账号。');
    this.store.limit('tap-login', 5, 60000);
    this.endLogin(); this.loggingIn = true;
    try {
      const qr = await this.web.login();
      const lifetime = 270000;
      const expires = Date.now() + lifetime, key = id();
      this.login = { ...qr, id: key, expires, owner: hash(owner), timer: setTimeout(() => this.endLogin(), lifetime).unref() };
      return { id: key, expiresAt: iso(expires), image: qr.image, state: 'waiting' };
    } finally { this.loggingIn = false; }
  }
  async poll(owner: string, key: string): Promise<Api['TapLogin']> {
    const flow = this.login;
    if (!flow || flow.id !== key || flow.owner !== hash(owner)) throw new Fault(410, 'FLOW_EXPIRED', '扫码已结束，请重新生成二维码。');
    const result: Api['TapLogin'] = { id: key, expiresAt: iso(flow.expires), image: null, state: 'waiting' };
    const session = await flow.session();
    if (flow !== this.login || flow.expires <= Date.now()) return { ...result, state: 'expired' };
    if (!session) return result;
    this.endLogin();
    this.store.tx(() => { this.setSession(session); this.save({ ...initial(), enabled: true, message: '已连接 TapTap，正在核对本期活动。' }); });
    void this.run(!this.accounts.settings().pauseScheduler, 'login').catch(() => {});
    return { ...result, state: 'connected' };
  }

  start() {
    const tick = () => { void this.tick().catch(() => {}); };
    this.timer = setInterval(tick, 60000).unref();
    tick();
  }
  async stop() {
    clearInterval(this.timer);
    this.endLogin();
    await this.work;
  }
  async tick(now = Date.now()) {
    const s = this.status();
    if (this.work || !s.enabled || this.accounts.settings().pauseScheduler || !this.connected()) return;
    if (now < Date.parse(day(now) + 'T06:00:00+08:00')) return;
    if (s.attemptedOn === day(now) && (!s.retryAt || now < s.retryAt)) return;
    await this.run(true, 'scheduled');
  }
  async run(sign: boolean, source: TapRecord['source'] = sign ? 'manual' : 'sync') {
    if (!this.work) {
      if (!this.connected()) throw new Fault(409, 'ACCOUNT_REAUTH_REQUIRED', '请先扫码登录 TapTap。');
      this.work = this.execute(sign, source).finally(() => { this.work = undefined; });
    }
    await this.work;
    return this.panel();
  }
  private async execute(sign: boolean, source: TapRecord['source']) {
    const today = day();
    const s = this.status();
    let tab: TapPage | null = null, gained = 0;
    let versionNotice = '';
    let state: TapRecord['state'] = 'skipped';
    if (sign) { s.attemptedOn = today; s.retryAt = undefined; }
    const collect = (gift: TapGift | null) => { if (gift && this.collect(gift, s.activity!)) gained++; };
    try {
      const session = this.store.vault.open<TapSession>(this.store.get<string>('tap','session')!, 'tap-session');
      tab = await this.web.open(session, result => {
        if (!result) { versionNotice = '版本礼包暂未同步，请稍后重试。'; return; }
        if (result.needsClaim) versionNotice = '请在 TapTap 原神页面领取版本礼包，再同步。';
        for (const gift of result.gifts) {
          if (this.collect(gift, 'TapTap 原神版本礼包', 'version')) gained++;
        }
      });
      if (!tab) {
        Object.assign(s, { activity: null, url: null, duration: null, days: 0, total: 0, signedOn: undefined, message: '暂未发现原神签到活动。' });
        if (sign) s.retryAt = Date.now() + 4 * 3600000;
        return;
      }
      const { event } = tab;
      if (event.url !== s.url) { s.signedOn = undefined; s.days = 0; s.pending = undefined; }
      Object.assign(s, { activity: event.title, url: event.url, duration: event.duration, total: event.total });
      const update = async () => {
        const progress = await tab!.read();
        if (day() !== today) throw new Fault(409,'RUN_STATE_CONFLICT','已跨过北京时间零点，请重新同步。');
        s.days = progress.days;
        s.signedOn = progress.signed ? today : undefined;
        return progress;
      };
      let progress = await update();
      const signKey = event.key + ':' + today;
      if (s.pending === signKey && progress.signed) s.pending = undefined;
      if (s.pending?.startsWith(event.key + ':claim:') && !progress.claimable.some(n => s.pending === event.key + ':claim:' + n)) s.pending = undefined;
      const begin = (key: string) => {
        if (s.pending === key) throw new Fault(502,'UPSTREAM_OUTCOME_UNKNOWN','上次操作的结果还没确认，请在 TapTap App 核对后同步。');
        if (day() !== today) throw new Fault(409,'RUN_STATE_CONFLICT','已跨日，请重新同步。');
        s.pending = key; this.save(s);
      };
      if (sign && event.active && !progress.signed && !progress.disabled && progress.days < event.total) {
        begin(signKey);
        await tab.sign();
        progress = await update();
        if (!progress.signed) throw new Fault(502,'UPSTREAM_OUTCOME_UNKNOWN','TapTap 尚未确认签到，请稍后同步。');
        s.pending = undefined;
      }
      if (sign && event.active) for (const award of progress.claimable) {
        begin(event.key + ':claim:' + award);
        collect(await tab.claim(award));
        progress = await update();
        if (progress.claimable.includes(award)) throw new Fault(502,'UPSTREAM_OUTCOME_UNKNOWN','礼包领取待确认，请稍后同步。');
        s.pending = undefined;
      }
      for (const gift of await tab.gifts()) collect(gift);
      this.setSession(await tab.session());
      const summary = !event.active ? '活动未开放' : progress.claimable.length ? '有待领取的礼包' :
        progress.signed ? '今日已签到' : progress.days >= event.total ? '本期签到已完成' :
        progress.disabled ? '请在 TapTap App 查看签到条件' : '今日尚未签到';
      s.message = summary + (gained ? '。' : '，暂无新增兑换码。');
      const incomplete = !progress.signed && progress.days < event.total;
      if (s.pending || (event.active && incomplete && (sign || s.attemptedOn === today))) state = 'pending';
      else if (event.active || !sign) state = 'succeeded';
      if (sign && !event.active) s.retryAt = Date.now() + 4 * 3600000;
    } catch (e) {
      if (e instanceof Fault && e.code === 'ACCOUNT_REAUTH_REQUIRED') {
        this.store.remove('tap', 'session'); s.enabled = false;
      } else {
        if (e instanceof Fault && e.code === 'CAPABILITY_UNAVAILABLE') s.pending = undefined;
        if (tab) try { for (const gift of await tab.gifts()) collect(gift); } catch { /* Keep the original failure. */ }
        if (sign && !s.pending && !(e instanceof Fault && e.code === 'CAPABILITY_UNAVAILABLE')) s.retryAt = Date.now() + 2 * 3600000;
      }
      state = s.pending && this.connected() ? 'pending' : 'failed';
      s.message = e instanceof Fault ? e.message : s.pending ? '请求结果待确认，请同步礼包或在 App 内核对。' : 'TapTap 连接失败，请稍后重试。';
    } finally {
      if (gained) s.message += '新增 ' + gained + ' 个兑换码。';
      s.message += versionNotice;
      s.checkedAt = iso();
      try { this.record(s, source, state, gained); }
      finally { await tab?.close().catch(() => {}); }
    }
  }
}
