import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { Fault, iso } from './core.js';

const home = 'https://www.taptap.cn/app/168332?os=pc';
const origin = new URL(home).origin;
const base = '/webapiv2/event/game-sign/';
export type TapSession = Awaited<ReturnType<BrowserContext['storageState']>>;
export type TapGift = { title: string; code: string; expiresAt: string | null };
type VersionResult = { gifts: TapGift[]; needsClaim: boolean };
type VersionReceiver = (result: VersionResult | null) => void;
export type TapEvent = { key: string; title: string; duration: string; url: string; total: number; active: boolean; grouped: boolean; awards: number[] };
export type TapProgress = { signed: boolean; days: number; disabled: boolean; claimable: number[] };
export interface TapPage {
  event: TapEvent;
  read(): Promise<TapProgress>;
  sign(): Promise<void>;
  claim(award: number): Promise<TapGift | null>;
  gifts(): Promise<TapGift[]>;
  session(): Promise<TapSession>;
  close(): Promise<void>;
}
export interface TapBrowser {
  login(): Promise<{ image: string; session(): Promise<TapSession | null>; close(): Promise<void> }>;
  open(session: TapSession, versions: VersionReceiver): Promise<TapPage | null>;
}

const changed = () => new Fault(502, 'UPSTREAM_ERROR', 'TapTap 活动页面有变动，请打开活动核对。');
const expired = () => new Fault(409, 'ACCOUNT_REAUTH_REQUIRED', 'TapTap 登录已过期，请重新扫码。');
const unavailable = () => new Fault(502, 'UPSTREAM_ERROR', '暂时无法读取 TapTap 活动，请稍后再试。');

// TapTap's activity page submits form fields for both check-in and reward collection.
export function tapForm(fields: Record<string, string | number>) {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
  return form.toString();
}

export function tapFailure(status: number, path: string, message: unknown) {
  if (status === 401) return expired();
  const action = path === 'check_in' ? '签到' : path.endsWith('accept-award') || path.endsWith('accept_award') ? '领取礼包' : '查询';
  const prefix = 'TapTap ' + action + '失败（HTTP ' + status + '）';
  if (status === 400 && typeof message === 'string' && message.includes('必填')) {
    const field = ['activity_code', 'award_id'].find(key => message.includes(key));
    return new Fault(422, 'CAPABILITY_UNAVAILABLE', prefix + '，缺少必填参数' + (field ? ' ' + field : '') + '。');
  }
  if (status === 403 || status === 429 || (typeof message === 'string' && /验证|客户端|频繁/.test(message)))
    return new Fault(422, 'CAPABILITY_UNAVAILABLE', prefix + '，请在 App 内核对签到或验证，再同步礼包。');
  return new Fault(502, 'UPSTREAM_ERROR', prefix + '，请稍后同步并核对结果。');
}

export function discover(html: string) {
  // Only follow the game-sign link of an announced Genshin check-in, never arbitrary page links.
  const content = html.replaceAll('\\u002F', '/');
  const entries = [...content.matchAll(/"check_in","[^"]{1,80}","([^"]{1,140})","[^"]*","\/events\/game-sign\/([a-zA-Z0-9_-]{3,64})"/g)];
  const match = entries.find(m => m[1]!.includes('原神') && m[1]!.includes('签到'));
  if (match) return match[2]!;
  if (!content.includes('原神') || content.includes('/events/game-sign/') || content.includes('专属签到')) throw changed();
  return null;
}

export function readEvent(key: string, detail: any): TapEvent {
  const info = detail?.daily_check_in;
  if (info?.app_id !== 168332 || !info.page_title?.includes('原神') || !Array.isArray(detail.history_sign_rewards)) throw changed();
  const awards = detail.history_sign_rewards.map((a: any) => a.award_id);
  if (!awards.length || awards.length > 60 || !awards.every(Number.isSafeInteger)) throw changed();
  return { key, title: info.page_title.replace(/^原神-原神/, '原神'), duration: String(info.duration ?? ''),
    url: origin + '/events/game-sign/' + key, total: awards.length, grouped: info.is_use_prize_group === true,
    active: info.enable === true && info.status === 1, awards };
}

export function readProgress(event: TapEvent, data: any): TapProgress {
  const d = data?.daily_check_in, button = d?.check_in_button, days = d?.check_in_log?.total_check_in_days;
  if (typeof button?.today_is_checked !== 'boolean' || typeof button.disabled !== 'boolean' ||
      !Number.isSafeInteger(days) || days < 0 || !Array.isArray(d.award_list)) throw changed();
  return { days, signed: button.today_is_checked, disabled: button.disabled,
    claimable: event.awards.filter(id => d.award_list.some((a: any) => a.award_id === id && a.status === 1 && a.disabled === false)) };
}

export function readGift(entry: any, grouped: boolean): TapGift | null {
  const prize = grouped ? entry?.prize : entry?.award;
  if (grouped && (prize?.type !== 2 || entry.code_direct_delivery)) return null;
  const code = grouped ? entry.code : entry?.sn;
  if (typeof code !== 'string' || !/^[a-zA-Z0-9_-]{6,64}$/.test(code)) return null;
  const time = prize?.expired_time ?? entry.expired_time;
  return { code, title: String(prize?.title || prize?.award_title || entry.award_title || '签到礼包').slice(0,100),
    expiresAt: Number.isSafeInteger(time) && time > 0 && time < 1e11 ? iso(time * 1000) : null };
}

export function readVersionGifts(data: unknown): VersionResult {
  const activities = (data as { activity_list?: unknown } | null)?.activity_list;
  if (!Array.isArray(activities)) throw changed();
  const gifts: TapGift[] = [];
  let needsClaim = false;
  for (const activity of activities) {
    if (activity?.label_type !== 'gift' || !Array.isArray(activity.game_number_list)) continue;
    for (const entry of activity.game_number_list) {
      if (entry?.app_id !== 168332 || typeof entry.label !== 'string' ||
          !entry.label.includes('原神') || !entry.label.includes('版本礼包')) continue;
      if (entry.is_received === false) { needsClaim = true; continue; }
      if (entry.is_received !== true || entry.can_delivery === true) continue;
      const gift = readGift({ sn: entry.sn, award_title: entry.label, expired_time: entry.expired_time }, false);
      if (gift) gifts.push(gift);
    }
  }
  return { gifts, needsClaim };
}

async function versionGifts(page: Page) {
  // The game page's gift drawer is independent of the time-limited daily event.
  const endpoint = '/webapiv2/app-news/v1/list';
  const response = page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.origin === origin && url.pathname === endpoint && url.searchParams.get('app_id') === '168332';
  }, { timeout: 10000 });
  const [res] = await Promise.all([response,
    page.getByText('领礼包', { exact: true }).filter({ visible: true }).first().click({ timeout: 5000 })]);
  if (!res.ok()) throw unavailable();
  const json = await res.json();
  if (json?.success !== true) throw unavailable();
  return readVersionGifts(json.data);
}

async function launch(session?: TapSession) {
  const executablePath = process.env.TAPTAP_CHROMIUM_PATH || ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync);
  const browser = await chromium.launch({ executablePath, chromiumSandbox: true, timeout: 12000,
    env: { HOME: tmpdir(), PATH: process.env.PATH ?? '', LANG: 'C.UTF-8' } }).catch(() => {
      throw new Fault(503, 'CAPABILITY_UNAVAILABLE', '无法启动 TapTap 登录，请检查服务器 Chromium 和沙箱配置。');
    });
  try {
    const context = await browser.newContext({ storageState: session, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(home, { waitUntil: 'domcontentloaded' });
    return { page, close: () => browser.close(), session: async () => {
      const state = await context.storageState();
      return { cookies: state.cookies.filter(c => ['www.taptap.cn','taptap.cn','.taptap.cn'].includes(c.domain)),
        origins: state.origins.filter(o => o.origin === origin) };
    } };
  } catch { await browser.close(); throw unavailable(); }
}

const avatar = '.user-avatar-with-menu--header';
const authTrigger = '.user-avatar-with-menu__avatar-trigger';
function signedIn(page: Page) {
  return page.locator(avatar + ' ' + authTrigger).first();
}

export class TapWeb implements TapBrowser {
  async login() {
    const tab = await launch();
    const { page } = tab;
    try {
      await page.locator(avatar).getByText('登录', { exact: true }).first().click();
      await page.waitForURL('https://accounts.taptap.cn/login**', { waitUntil: 'domcontentloaded' });
      const qr = page.locator('canvas').first();
      if (!await qr.isVisible()) await page.getByAltText('QR Code').click();
      await qr.waitFor({ state: 'visible' });
      await page.waitForFunction(() => {
        const canvas = document.querySelector('canvas');
        return canvas && canvas.width > 100 && canvas.toDataURL().length > 2000;
      });
      const image = await qr.evaluate(el => (el as HTMLCanvasElement).toDataURL());
      return { image, close: tab.close, session: async () => {
        if (new URL(page.url()).origin !== origin || !await signedIn(page).isVisible()) return null;
        return tab.session();
      } };
    } catch { await tab.close(); throw new Fault(502,'UPSTREAM_ERROR','未能载入 TapTap 官方二维码，请重新生成。'); }
  }

  async open(session: TapSession, versions: VersionReceiver): Promise<TapPage | null> {
    const tab = await launch(session);
    const { page } = tab;
    try {
      await page.locator(avatar + ' ' + authTrigger + ', ' + avatar + '.user-avatar-with-menu--guest').first().waitFor({ state: 'attached' });
      if (!await signedIn(page).count()) throw expired();
      const html = await page.content();
      versions(await versionGifts(page).catch(() => null));
      const key = discover(html);
      if (!key) { await tab.close(); return null; }
      const dynamic = 'dynamic_data/' + key;
      const request = page.waitForRequest(r => {
        const url = new URL(r.url());
        return url.origin === origin && url.pathname === base + dynamic;
      });
      const [req] = await Promise.all([request, page.goto(origin + '/events/game-sign/' + key, { waitUntil: 'domcontentloaded' })]);
      // Reuse the official page's web client parameters in the same origin and session.
      const query = new URL(req.url()).search;
      const call = async (path: string, body?: Record<string, string | number>) => {
        const response = await page.evaluate(async ({ url, body }) => {
          if (location.origin !== new URL(url).origin) return { status: 403, json: null };
          const token = document.cookie.split('; ').find(c => c.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
          const r = await fetch(url, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
            headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest',
              ...(token ? { 'X-XSRF-TOKEN': decodeURIComponent(token) } : {}),
              ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' } : {}) }, body });
          return { status: r.status, json: await r.json().catch(() => null) };
        }, { url: origin + base + path + query, body: body ? tapForm(body) : undefined });
        const { status, json } = response;
        if (status !== 200 || json?.success !== true) {
          throw tapFailure(status, path, json?.data?.msg);
        }
        return json.data;
      };
      const event = readEvent(key, await call('detail/' + key));
      return { event, session: tab.session, close: tab.close,
        read: async () => readProgress(event, await call(dynamic)),
        sign: async () => { await call('check_in', { activity_code: key }); },
        claim: async award => readGift(await call(event.grouped ? 'v2/check-in-accept-award' : 'check_in_accept_award', { award_id: award }), event.grouped),
        gifts: async () => {
          const data = await call((event.grouped ? 'v2/my-award-list/' : 'get_my_award_list/') + key);
          const list = event.grouped ? data?.award_list : data?.check_in_award;
          if (!Array.isArray(list)) throw changed();
          return list.map((a: unknown) => readGift(a, event.grouped)).filter((a: TapGift | null): a is TapGift => !!a);
        }
      };
    } catch (e) { await tab.close(); throw e instanceof Fault ? e : unavailable(); }
  }
}
