import { Fault, iso, type Api } from './core.js';
import type { PrivateAccount } from './accounts.js';
import { MihoyoGames, roleId } from './games.js';
import { numeric, record, text, workingCookie } from './upstream.js';

export type Good = Api['MallGood'];
export type Destination = { target: Api['MallTarget']; fields: Record<string, string> };
export type Detail = { good: Good; biz: string; limited: boolean };
export interface MallSource {
  catalog(): Promise<Good[]>;
  detail(p: PrivateAccount, item: Good): Promise<Detail>;
  destinations(p: PrivateAccount, detail: Detail, fingerprint: (value: string) => string): Promise<Destination[]>;
  submit(p: PrivateAccount, id: string, destination: Destination): Promise<'succeeded' | 'sold_out' | 'verify' | 'rejected' | 'unknown'>;
}

const base = 'https://api-takumi.mihoyo.com';
const goods = base + '/mall/v1/web/goods/';
const params = '?app_id=1&point_sn=myb';
const invalid = () => new Fault(502, 'UPSTREAM_ERROR', '兑换中心数据不完整，请到米游社核对');
function label(x: unknown) {
  const value = text(x).trim();
  if (!value || value.length > 160) throw invalid();
  return value;
}
function number(x: unknown) {
  const value = typeof x === 'string' && /^\d+$/.test(x) ? Number(x) : numeric(x);
  if (!Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
}
function timestamp(x: unknown) {
  if (x == null || x === '' || x === '0' || x === 0) return null;
  const seconds = number(x);
  if (seconds > 9999999999) throw invalid();
  return iso(seconds * 1000);
}
function picture(value: unknown) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && /(^|\.)(mihoyo\.com|miyoushe\.com|mihoyo\.com\.cn)$/.test(url.hostname) && !url.username && !url.password) return url.href;
  } catch { /* Render a local icon instead. */ }
  return null;
}

export function readGood(row: Record<string, unknown>, game: string): Good {
  const kind = row.type === 1 ? 'address' : row.type === 2 ? (row.game_biz ? 'role' : 'account') : 'unsupported';
  // "total" is the remaining inventory, even when a later replenishment is advertised.
  const unlimited = row.unlimit === true;
  const stock = unlimited || row.total == null ? null : number(row.total);
  const end = timestamp(row.end ?? row.sale_end_time);
  const future = (value: string | null) => value && Date.parse(value) > Date.now() &&
    (!end || Date.parse(value) < Date.parse(end)) ? value : null;
  const nextAt = future(timestamp(row.next_time));
  const nextStock = nextAt && row.next_num != null ? number(row.next_num) : null;
  const preSale = row.status === 'not_in_sell';
  const start = future(timestamp(row.sale_start_time)) ?? future(timestamp(row.start));
  const at = preSale ? start ?? nextAt : unlimited || (stock ?? 0) > 0 ? null : nextAt;
  return {
    id: label(row.goods_id), name: label(row.goods_name || row.name), game, image: picture(row.icon),
    price: number(row.price), kind, at, end, nextAt, nextStock,
    unlimited: unlimited && (!preSale || !!at), stock: preSale && !at ? null : stock
  };
}

export class MallWeb extends MihoyoGames implements MallSource {
  private auth(p: PrivateAccount) {
    return { Cookie: workingCookie(p.credentials), 'x-rpc-device_id': p.device.id, 'Content-Type': 'application/json' };
  }
  async catalog() {
    const items = new Map<string, Good>();
    const page = async (game: string, n: number) => this.ok((await this.call(goods + 'list' + params +
      '&page_size=20&page=' + n + '&game=' + encodeURIComponent(game), 'GET', {})).json);
    const first = await page('', 1);
    const groups = Array.isArray(first.games) ? first.games.map(x => {
      const g = record(x);
      return { key: text(g.key), name: label(g.name) };
    }).filter(g => g.key && g.key !== 'all') : [];
    if (!groups.length) groups.push({ key: '', name: '米游社' });
    if (groups.length > 30) throw invalid();
    for (const group of groups) {
      const seen = new Set<string>();
      for (let n = 1; n <= 50; n++) {
        const data = !group.key && n === 1 ? first : await page(group.key, n);
        if (!Array.isArray(data.list)) throw invalid();
        const before = seen.size;
        for (const raw of data.list) {
          const item = readGood(record(raw), group.name);
          seen.add(item.id);
          if (!items.has(item.id)) items.set(item.id, item);
        }
        if (!data.list.length || data.has_more === false || (data.has_more !== true &&
          (data.list.length < 20 || (typeof data.total === 'number' && data.total > 0 && seen.size >= data.total)))) break;
        if (before === seen.size || n === 50) throw invalid();
      }
    }
    return [...items.values()];
  }
  async detail(p: PrivateAccount, item: Good) {
    const data = this.ok((await this.call(goods + 'detail' + params + '&goods_id=' + encodeURIComponent(item.id), 'GET', this.auth(p))).json);
    const good = readGood(data, item.game);
    if (good.id !== item.id || (!data.game_biz && good.kind === 'account' && item.game !== '米游社')) throw invalid();
    const limit = number(data.account_cycle_limit ?? 0);
    return { good, biz: data.game_biz ? label(data.game_biz) : '', limited: limit > 0 && number(data.account_exchange_num) >= limit };
  }
  async destinations(p: PrivateAccount, { good, biz }: Detail, fingerprint: (value: string) => string): Promise<Destination[]> {
    if (good.kind === 'role') {
      const roles = await this.gameRoles(p.credentials, p.device);
      return roles.filter(r => r.gameBiz === biz).map(r => ({
        target: { id: roleId(r), label: r.nickname + ' · ' + r.regionName + ' · ' + r.uid },
        fields: { game_biz: biz, uid: r.uid, region: r.region }
      }));
    }
    if (good.kind === 'address') {
      const data = this.ok((await this.call(base + '/account/address/list?t=' + Date.now(), 'GET', this.auth(p))).json);
      if (!Array.isArray(data.list)) throw invalid();
      return data.list.map(x => {
        const a = record(x), address = label(a.id), mobile = label(a.connect_mobile);
        const key = JSON.stringify([address, a.connect_name, mobile, a.province_name, a.city_name, a.county_name, label(a.addr_ext)]);
        return { target: { id: fingerprint(key), label: label(a.connect_name).slice(0, 1) + '** · ' + label(a.city_name) + (a.county_name || '') + ' · 尾号 ' + mobile.slice(-4) },
          fields: { address_id: address } };
      });
    }
    return good.kind === 'account' ? [{ target: { id: 'account', label: '当前米游社账号' }, fields: {} }] : [];
  }
  async submit(p: PrivateAccount, id: string, dest: Destination) {
    const { json } = await this.call('https://api-takumi.miyoushe.com/mall/v1/web/goods/exchange', 'POST',
      this.auth(p), { app_id: 1, point_sn: 'myb', goods_id: id, exchange_num: 1, ...dest.fields });
    const code = numeric(json.retcode);
    const message = typeof json.message === 'string' ? json.message : '';
    if (code === 0) {
      const data = record(json.data);
      if (data.risk_code || data.challenge || data.need_verify) return 'verify';
      if (data.success === false || data.result === false || data.error) return 'unknown';
      return data.order_id || data.exchange_id || data.success === true || data.result === true ? 'succeeded' as const : 'unknown' as const;
    }
    if (/验证|风控|频繁/.test(message)) return 'verify';
    if (/已售罄|库存不足|已兑完|已抢完/.test(message)) return 'sold_out';
    return /不足|限购|限兑|等级|已兑换|登录/.test(message) ? 'rejected' : 'unknown';
  }
}
