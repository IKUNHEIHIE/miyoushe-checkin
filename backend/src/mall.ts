import { setTimeout as wait } from 'node:timers/promises';
import { Fault, id, iso, type Api } from './core.js';
import type { Accounts } from './accounts.js';
import type { Notifications } from './notifications.js';
import { NeedCaptcha, type Upstream } from './upstream.js';
import type { MallSource, Good, Detail } from './mall-web.js';

type Order = Api['MallOrder'];
type Quote = { preview: Api['MallPreview']; expires: number };
type Catalog = { goods: Good[]; fetchedAt: string };
const blocked = (message: string) => new Fault(422, 'CAPABILITY_UNAVAILABLE', message);
const time = (good: Good) => good.at ? Date.parse(good.at) : 0;
const active = (o: Order) => ['waiting', 'submitting', 'unknown'].includes(o.state);
const uncertain = '兑换结果待核对，请在米游社查看兑换记录，勿重复提交';
function validate(detail: Detail) {
  const g = detail.good;
  if (detail.limited) throw blocked('已达到本期兑换上限');
  if (g.kind === 'unsupported') throw blocked('该商品请在米游社兑换');
  if (g.end && Date.parse(g.end) <= Math.max(Date.now(), time(g))) throw blocked('本期兑换已结束');
  if (!g.at && !g.unlimited && !g.stock) throw blocked(g.stock === 0 ? '该商品已售罄' : '暂无可预约场次');
}

export class Mall {
  private catalog?: Catalog;
  private loading?: Promise<Catalog>;
  private quotes = new Map<string, Quote>();
  private pending = new Map<string, Promise<void>>();
  private timer?: ReturnType<typeof setInterval>;
  private stopping = false;
  private get store() { return this.accounts.store; }
  constructor(private accounts: Accounts, private upstream: Upstream, private source: MallSource | undefined,
    private locks: Set<string>, private notifications: Notifications,
    private readonly directory: Pick<MallSource, 'catalog'> | undefined = source) {
    for (const order of this.orders()) {
      if (order.state === 'submitting') this.finish(order, 'unknown', uncertain);
    }
  }
  private orders() { return this.store.all<Order>('mall_order'); }
  panel(accountId: string): Api['MallPanel'] {
    const a = this.accounts.get(accountId);
    return { account: a.remark || a.nickname, enabled: !!this.source, paused: !a.enabled || this.accounts.settings().pauseScheduler,
      balance: this.accounts.snapshot(accountId).totalPoints, serverTime: iso(), fetchedAt: this.catalog?.fetchedAt ?? null,
      goods: this.catalog?.goods ?? [], orders: this.orders().filter(o => o.accountId === accountId) };
  }
  private ready(accountId: string) {
    const account = this.accounts.get(accountId);
    if (!this.source) throw blocked('服务器未启用自动兑换');
    if (!account.enabled || this.accounts.settings().pauseScheduler) throw blocked('账号已停用或自动任务已暂停');
    if (account.status !== 'active') throw blocked('请先检查账号登录与验证状态');
    if (this.orders().some(o => o.accountId === accountId && o.state === 'unknown')) throw blocked(uncertain);
    return this.source;
  }
  private async balance(accountId: string) {
    const p = this.accounts.private(accountId);
    const raw = await this.upstream.missions(p.credentials, p.device);
    this.accounts.cache(accountId, raw);
    return raw.total;
  }
  async refresh(accountId: string) {
    this.accounts.row(accountId);
    if (!this.directory) throw blocked('暂时无法获取商品列表');
    this.store.limit('mall-refresh:' + accountId, 6, 60000);
    // The public catalog is shared, but balances and orders always belong to one account.
    const batchOpened = this.catalog?.goods.some(g => g.nextAt && Date.parse(g.nextAt) <= Date.now() || g.at && time(g) <= Date.now());
    if (!this.catalog || batchOpened || Date.parse(this.catalog.fetchedAt) < Date.now() - 30000) {
      this.loading ??= this.directory.catalog().then(goods => {
        const rank = (g: Good) => {
          if (g.end && Date.parse(g.end) <= Date.now()) return Infinity;
          if (g.at) return time(g);
          return g.unlimited || (g.stock ?? 0) > 0 ? 0 : Infinity;
        };
        goods.sort((a, b) => rank(a) - rank(b));
        return { goods, fetchedAt: iso() };
      }).finally(() => { this.loading = undefined; });
      this.catalog = await this.loading;
    }
    if (this.source && !this.accounts.busy(accountId) && !this.locks.has(accountId)) {
      try { await this.balance(accountId); }
      catch { return { ...this.panel(accountId), balance: null }; }
    }
    return this.panel(accountId);
  }
  private async inspect(accountId: string, item: Good, mode: 'preview' | 'execute') {
    const source = this.ready(accountId), p = this.accounts.private(accountId);
    const detail = await source.detail(p, item);
    if (detail.good.id !== item.id || detail.good.name !== item.name) throw blocked('商品信息已变更，请刷新');
    if (detail.good.price > item.price) throw blocked('商品价格上涨，请刷新后重新确认');
    validate(detail);
    const destinations = await source.destinations(p, detail, value => this.store.vault.mac('address:' + accountId, value));
    // A physical item's preview can open the address manager before it is reservable.
    const addressPreview = mode === 'preview' && detail.good.kind === 'address';
    if (!destinations.length && !addressPreview) throw blocked(detail.good.kind === 'address' ? '收货地址已失效，未提交' : '未找到匹配的游戏角色');
    const balance = await this.balance(accountId);
    if (balance < detail.good.price && !addressPreview) throw blocked('米游币余额不足');
    return { good: detail.good, balance, destinations };
  }
  async preview(accountId: string, goodsId: string) {
    this.accounts.requireIdle(accountId);
    this.store.limit('mall-preview:' + accountId, 15, 60000);
    const item = this.catalog?.goods.find(g => g.id === goodsId);
    if (!item) throw blocked('请刷新商品列表');
    try {
      const { good, balance, destinations } = await this.inspect(accountId, item, 'preview');
      const preview = { good, balance, targets: destinations.map(d => d.target), quote: id() };
      this.quotes.set(accountId, { preview, expires: Date.now() + 120000 });
      return preview;
    } catch (e) {
      if (e instanceof NeedCaptcha) throw blocked('请先在米游社完成验证');
      throw e;
    }
  }
  reserve(accountId: string, input: Api['MallReservation']) {
    this.ready(accountId);
    const q = this.quotes.get(accountId);
    if (!q || q.expires <= Date.now() || input.quote !== q.preview.quote || input.goodsId !== q.preview.good.id)
      throw blocked('商品确认已失效，请重新预约');
    const { good, targets } = q.preview, target = targets.find(t => t.id === input.targetId);
    if (!target) throw blocked('请重新选择接收目标');
    if (q.preview.balance < good.price) throw blocked('米游币余额不足');
    if (good.at && time(good) < Date.now() && time(good) > q.expires - 120000) throw blocked('场次已开始，请刷新后重新确认');
    if (input.repeat && !good.end) throw blocked('本期结束时间未知，仅支持本场');
    if (this.orders().some(o => o.accountId === accountId && o.good.id === good.id && (active(o) || o.state === 'succeeded' && o.good.end === good.end)))
      throw blocked('该商品已预约或已兑换');
    const now = iso();
    const order: Order = { id: id(), accountId, good: { ...good, at: time(good) > Date.now() ? good.at : now },
      target, repeat: input.repeat, state: 'waiting', message: '等待开抢', createdAt: now, updatedAt: now };
    this.store.put('mall_order', order.id, order);
    this.quotes.delete(accountId);
    return order;
  }
  resolve(accountId: string, orderId: string, redeemed: boolean) {
    const o = this.store.get<Order>('mall_order', orderId);
    if (!o || o.accountId !== accountId) throw new Fault(404, 'NOT_FOUND', '预约不存在');
    if (o.state !== 'unknown') throw blocked('该预约无须核对');
    return this.finish(o, redeemed ? 'succeeded' : 'failed', redeemed ? '已人工核对 · 兑换成功' : '已人工核对 · 未兑换');
  }
  cancel(accountId: string, orderId: string) {
    const o = this.store.get<Order>('mall_order', orderId);
    if (!o || o.accountId !== accountId) throw new Fault(404, 'NOT_FOUND', '预约不存在');
    if (o.state !== 'waiting') throw blocked('该预约已提交或结束，无法取消');
    return this.finish(o, 'canceled', '已取消');
  }
  private finish(o: Order, state: Order['state'], message: string) {
    const saved = { ...o, state, message, updatedAt: iso() };
    this.store.put('mall_order', o.id, saved);
    if (!['canceled', 'waiting', 'submitting'].includes(state)) {
      this.notifications.queue('mall-' + o.id, '米游币兑换 · ' + message, o.good.name + ' · ' + message, state === 'succeeded');
    }
    return saved;
  }
  private rollover(o: Order, next: Good) {
    if (o.repeat && o.good.end && next.end === o.good.end && next.id === o.good.id &&
      next.price <= o.good.price && next.name === o.good.name && next.kind === o.good.kind &&
      time(next) > Math.max(time(o.good), Date.now()) && time(next) < Date.parse(o.good.end)) {
      return this.finish({ ...o, good: next }, 'waiting', '本场已售罄，已预约下一场');
    }
    return this.finish(o, 'failed', '本场已售罄或场次已变更');
  }
  private async execute(o: Order) {
    const { accountId } = o, due = time(o.good);
    const waiting = () => this.store.get<Order>('mall_order', o.id)?.state === 'waiting';
    if (Date.now() > due + 30000) { this.finish(o, 'failed', '已错过场次，未提交'); return; }
    if (this.locks.has(accountId) || this.accounts.busy(accountId)) return;
    if (this.orders().some(other => other.accountId === accountId && other.state === 'unknown')) return;
    this.locks.add(accountId);
    try {
      const version = this.accounts.row(accountId).credential_version;
      const { good, destinations } = await this.inspect(accountId, o.good, 'execute');
      if (!waiting()) return;
      if (good.kind !== o.good.kind || good.end !== o.good.end) throw blocked('商品或活动已变化，未提交');
      const dest = destinations.find(d => d.target.id === o.target.id);
      if (!dest) throw blocked('角色或地址已变更，未提交');
      if (time(good) > due) {
        if (Date.now() < due) throw blocked('开抢时间已变化，请重新预约');
        this.rollover(o, good);
        return;
      }
      if (time(good) < due && time(good) > 0 && due > Date.parse(o.createdAt)) throw blocked('开抢时间已变化，请重新预约');
      // A scheduled release can still have zero current stock during the preflight.
      // validate() already rejects a sold-out item with no remaining release.
      if (due > Date.now()) await wait(due - Date.now());
      if (!waiting() || this.stopping) return;
      const source = this.ready(accountId);
      if (version !== this.accounts.row(accountId).credential_version) throw blocked('登录状态已变化，未提交');
      if (Date.now() < due || Date.now() > due + 30000 || good.end && Date.parse(good.end) <= Date.now()) throw blocked('场次已失效，未提交');
      // Persist before the only write. Never replay an ambiguous exchange after a crash.
      o.good.price = good.price;
      this.finish(o, 'submitting', '正在兑换');
      const p = this.accounts.private(accountId);
      const result = await source.submit(p, good.id, dest);
      if (result === 'sold_out') {
        const next = o.repeat ? await source.detail(p, good).catch(() => null) : null;
        if (next && !next.limited) this.rollover(o, next.good);
        else this.finish(o, 'failed', '本场已售罄');
      } else if (result === 'succeeded') {
        this.finish(o, 'succeeded', '兑换成功');
        this.store.remove('missions', accountId);
        await this.balance(accountId).catch(() => undefined);
      } else if (result === 'unknown') this.finish(o, 'unknown', uncertain);
      else this.finish(o, 'failed', result === 'verify' ? '需要在米游社完成验证，已停止' : '兑换未通过，请到米游社核对资格');
    } catch (e) {
      const state = this.store.get<Order>('mall_order', o.id)?.state;
      if (state === 'submitting') this.finish(o, 'unknown', uncertain);
      else if (state === 'waiting') this.finish(o, 'failed', e instanceof Fault ? e.message :
        e instanceof NeedCaptcha ? '请先到米游社完成验证' : '无法核对商品，未提交');
    } finally { this.locks.delete(accountId); }
  }
  async tick() {
    if (this.stopping || !this.source || this.accounts.settings().pauseScheduler) return;
    const seen = new Set<string>(), tasks: Promise<void>[] = [];
    const orders = this.orders().reverse().filter(o => o.state === 'waiting' && time(o.good) <= Date.now() + 5000)
      .sort((a, b) => time(a.good) - time(b.good) || a.createdAt.localeCompare(b.createdAt));
    for (const order of orders) {
      const key = order.accountId;
      if (seen.has(key) || this.pending.has(key)) continue;
      seen.add(key);
      const task = this.execute(order).finally(() => this.pending.delete(key));
      this.pending.set(key, task);
      tasks.push(task);
    }
    await Promise.all(tasks);
  }
  start() {
    if (this.source) this.timer = setInterval(() => void this.tick().catch(() => undefined), 1000);
    this.timer?.unref();
  }
  async stop() {
    this.stopping = true;
    clearInterval(this.timer);
    await Promise.allSettled(this.pending.values());
  }
}
