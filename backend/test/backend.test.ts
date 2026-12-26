import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep, basename } from 'node:path';
import { buildApp } from '../src/app.js';
import { Fault, Vault, day, iso, nextSchedule } from '../src/core.js';
import type { Api, Config, Credentials, Device } from '../src/core.js';
import type { LoginToken, MissionState, Upstream } from '../src/upstream.js';
import { MihoyoUpstream, NeedCaptcha, workingCookie } from '../src/upstream.js';
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import { DatabaseSync } from 'node:sqlite';
import { MihoyoGames, roleId } from '../src/games.js';
import { WebQrUpstream } from '../src/qr-login.js';
import { MallWeb, readGood, type MallSource } from '../src/mall-web.js';
import { Storage } from '../src/storage.js';
import { Mall } from '../src/mall.js';
import { TapTap } from '../src/taptap.js';
import { discover, readGift, readEvent, readProgress, readVersionGifts, tapForm, tapFailure, type TapBrowser } from '../src/taptap-web.js';
import type { BoundRole, GameInfo, GameUpstream } from '../src/games.js';

const spec = JSON.parse(readFileSync(new URL('../../docs/openapi.json', import.meta.url), 'utf8'));
const responseAjv = new Ajv({ strict: false }); (addFormats as unknown as (a: Ajv) => void)(responseAjv);
responseAjv.addSchema({ ...spec, $id: 'https://contract.invalid/openapi' });
const observedOperations = new Set<string>();
function checkResponse(method: string, path: string, status: number, data: unknown) {
  const url = path.split('?')[0]!;
  for (const [template, methods] of Object.entries(spec.paths) as [string, any][]) {
    if (!new RegExp('^' + template.replace(/\{[^}]+\}/g, '[^/]+') + '$').test(url)) continue;
    const operation = methods[method.toLowerCase()]; if (!operation) continue; observedOperations.add(operation.operationId);
    const response = operation.responses[String(status)] ?? operation.responses.default;
    const reference = response.content['application/json'].schema.$ref;
    const validate = responseAjv.getSchema('https://contract.invalid/openapi' + reference);
    assert.ok(validate, reference); assert.ok(validate(data), operation.operationId + ': ' + JSON.stringify(validate.errors)); return;
  }
  assert.fail('Unrecognized route in test: ' + method + ' ' + path);
}

class FakeUpstream implements Upstream {
  smsCalls = 0; loginCalls = 0; signCalls: string[] = []; reads: string[] = []; exchanges: string[] = [];
  requireCaptcha = false; signCaptcha = false; signedAccounts = new Set<string>(); unknownWrite = false; expiredRoot = false; verifyFails = false;
  balances = new Map<string, number>();
  challenge(): NeedCaptcha { return new NeedCaptcha({ version: 'gt4', config: { captchaId: 'synthetic-not-official', challenge: null, newCaptcha: null, offline: false, product: 'bind', language: 'zho', riskType: 'slide', userInfo: null }, verify: async value => { if (value.version !== 'gt4' || value.result.pass_token !== 'synthetic-proof') throw new Fault(422, 'CHALLENGE_FAILED', '模拟验证结果无效'); return 'verified'; } }); }
  async sendSms(_phone: string, _device: Device, proof?: string) { this.smsCalls++; if (this.requireCaptcha && proof !== 'verified') throw this.challenge(); return { actionType: 'login', countdown: 60 }; }
  async login(phone: string, code: string, _actionType?: string, _device?: Device, _proof?: string) { this.loginCalls++; if (code !== '012345') throw new Fault(422, 'SMS_CODE_INVALID', '验证码无效'); const aid = phone.endsWith('2') ? '200000002' : '100000001'; return { aid, mid: 'mid-' + aid, stoken: 'v2_synthetic-' + aid }; }
  async exchange(token: LoginToken, _device?: Device): Promise<Credentials> { this.exchanges.push(token.aid); if (this.expiredRoot) throw new Fault(409, 'ACCOUNT_REAUTH_REQUIRED', '模拟根凭据失效'); return { ...token, ltoken: 'synthetic-l-' + token.aid, cookieToken: 'synthetic-cookie-' + token.aid, cookieExpiresAt: iso(Date.now() + 172800000) }; }
  async missions(c: Credentials, _device?: Device): Promise<MissionState> { this.reads.push(c.aid); assert.equal(c.cookieToken, 'synthetic-cookie-' + c.aid); assert.equal(c.stoken, 'v2_synthetic-' + c.aid); if (this.verifyFails) throw new Fault(504, 'UPSTREAM_TIMEOUT', '模拟查询超时'); const completed = this.signedAccounts.has(c.aid); return { total: this.balances.get(c.aid) ?? 1000, received: completed ? 30 : 0, canGet: completed ? 0 : 30, states: [{ mission_id: 58, mission_key: 'continuous_sign', happened_times: Number(completed), process: Number(completed), is_get_award: completed }] }; }
  async sign(c: Credentials, _d: Device, _community: number, proof?: string) { this.signCalls.push(c.aid); if (this.signCaptcha && proof !== 'verified') throw this.challenge(); if (this.unknownWrite) throw new Fault(502, 'UPSTREAM_OUTCOME_UNKNOWN', '模拟写入超时'); if (this.signedAccounts.has(c.aid)) return { retcode: 1008, points: 0 }; this.signedAccounts.add(c.aid); this.balances.set(c.aid, 1030); return { retcode: 0, points: 30 }; }
}
const origin = 'http://localhost:5173';
const config = (path = ':memory:', key = randomBytes(32)): Config => ({ databasePath: path, key, origins: [origin], secureCookie: false, timeoutMs: 1000, host: '127.0.0.1', port: 3000 });
async function harness(t: test.TestContext, fake = new FakeUpstream(), cfg = config(), gamesUpstream?: GameUpstream, qrUpstream?: Pick<WebQrUpstream, 'create' | 'poll'>, tapBrowser?: TapBrowser, mallSource?: MallSource) {
  const sentMail: unknown[] = [];
  const ctx = await buildApp(cfg, { upstream: fake, gamesUpstream, qrUpstream, tapBrowser, mallSource, startWorker: false, mailSender: async (...args) => { sentMail.push(args); } }); t.after(() => ctx.app.close());
  const setup = await ctx.app.inject({ method: 'POST', url: '/api/v1/setup', headers: { origin }, payload: { username: 'admin', password: 'synthetic-admin-password' } }); assert.equal(setup.statusCode, 201, setup.body);
  assert.equal(setup.headers['set-cookie'], undefined);
  const login = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { username: 'admin', password: 'synthetic-admin-password' } }); assert.equal(login.statusCode, 200, login.body);
  checkResponse('POST', '/setup', setup.statusCode, setup.json()); checkResponse('POST', '/auth/login', login.statusCode, login.json());
  const cookie = login.headers['set-cookie']!.toString().split(';')[0]!, csrf = login.json().data.csrfToken;
  async function api(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, key = randomUUID()) { const r = await ctx.app.inject({ method, url: '/api/v1' + path, headers: { origin, cookie, 'x-csrf-token': csrf, 'idempotency-key': key }, ...(body !== undefined ? { payload: body as any } : {}) }); checkResponse(method, path, r.statusCode, r.json()); return r; }
  async function bind(phone = '13900000001') { const token = await fake.login(phone, '012345'); const c = await fake.exchange(token); return ctx.accounts.bind(phone, { id: randomUUID() }, c); }
  return { ...ctx, fake, cfg, api, bind, cookie, csrf, sentMail };
}
test('contract routes build; initialization, auth, CSRF, origin and unknown fields are enforced', async t => {
  const h = await harness(t);
  assert.equal((await h.api('GET', '/health')).json().data.status, 'ok');
  assert.equal((await h.api('GET', '/setup/status')).json().data.initialized, true);
  const repeatSetup = await h.app.inject({ method: 'POST', url: '/api/v1/setup', headers: { origin }, payload: { username: 'another-admin', password: 'synthetic-other-password' } });
  assert.equal(repeatSetup.statusCode, 409);
  assert.equal(repeatSetup.json().error.code, 'ALREADY_INITIALIZED');
  assert.equal((await h.api('GET', '/auth/session')).json().data.admin.username, 'admin');
  const unauth = await h.app.inject('/api/v1/accounts'); assert.equal(unauth.statusCode, 401);
  const noCsrf = await h.app.inject({ method: 'POST', url: '/api/v1/login-flows', headers: { origin, cookie: h.cookie, 'idempotency-key': randomUUID() }, payload: { phone: '13900000001', countryCode: '+86' } }); assert.equal(noCsrf.statusCode, 403);
  const evil = await h.app.inject({ method: 'GET', url: '/api/v1/accounts', headers: { origin: 'https://evil.invalid', cookie: h.cookie } }); assert.equal(evil.statusCode, 403);
  const extra = await h.api('POST', '/login-flows', { phone: '13900000001', countryCode: '+86', stoken: 'must-not-accept' }); assert.equal(extra.statusCode, 400);
  const cookieConfig = (await h.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { username: 'admin', password: 'synthetic-admin-password' } })).headers['set-cookie']!.toString(); assert.match(cookieConfig, /HttpOnly/); assert.match(cookieConfig, /SameSite=Lax/);
  assert.equal((await h.api('POST', '/auth/logout')).statusCode, 200);
  assert.equal((await h.api('GET', '/auth/session')).statusCode, 401);
});
test('new-device SMS login, manual challenge, leading-zero code and duplicate account protection', async t => {
  const h = await harness(t); h.fake.requireCaptcha = true;
  const create = await h.api('POST', '/login-flows', { phone: '13900000001', countryCode: '+86' }); assert.equal(create.statusCode, 201, create.body); const flow = create.json().data;
  assert.equal(h.fake.smsCalls, 0);
  const sms = await h.api('POST', `/login-flows/${flow.id}/send-sms`); assert.equal(sms.statusCode, 200, sms.body); assert.equal(sms.json().data.state, 'awaiting_captcha');
  const cid = sms.json().data.challengeId, c = await h.api('GET', `/challenges/${cid}`); assert.equal(c.json().data.version, 'gt4');
  const bad = await h.api('POST', `/challenges/${cid}/submit`, { version: 'gt4', result: { lot_number: 'synthetic-lot', captcha_output: 'synthetic-output', pass_token: 'bad', gen_time: '1' } }); assert.equal(bad.statusCode, 422);
  const renewed = await h.api('POST', `/challenges/${cid}/renew`); assert.equal(renewed.statusCode, 200, renewed.body);
  assert.equal((await h.api('GET', `/login-flows/${flow.id}`)).json().data.nextAction, 'solve_challenge');
  const proof = await h.api('POST', `/challenges/${renewed.json().data.id}/submit`, { version: 'gt4', result: { lot_number: 'synthetic-lot', captcha_output: 'synthetic-output', pass_token: 'synthetic-proof', gen_time: '1' } }); assert.equal(proof.statusCode, 200, proof.body);
  assert.equal((await h.api('GET', `/login-flows/${flow.id}`)).json().data.state, 'awaiting_sms_code');
  assert.equal((await h.api('POST', `/login-flows/${flow.id}/submit-code`, { code: 12345 })).statusCode, 400);
  const done = await h.api('POST', `/login-flows/${flow.id}/submit-code`, { code: '012345' }); assert.equal(done.statusCode, 202, done.body); assert.equal(done.json().data.state, 'completed');
  const account = await h.api('GET', '/accounts/' + done.json().data.accountId); assert.equal(account.json().data.credential.rootExpiresAt, null); assert.equal(account.json().data.phoneMasked, '139****0001');
  assert.doesNotMatch(account.body, /v2_synthetic|synthetic-cookie|13900000001/);
  assert.equal(h.fake.loginCalls, 1);
});
test('idempotency coalesces concurrent SMS; body changes conflict; cooldown survives new keys', async t => {
  const h = await harness(t), key = randomUUID();
  const created = await h.api('POST', '/login-flows', { phone: '13900000001', countryCode: '+86' }, key); const fid = created.json().data.id;
  assert.equal((await h.api('POST', '/login-flows', { phone: '13900000002', countryCode: '+86' }, key)).statusCode, 409);
  const smsKey = randomUUID(); const [a, b] = await Promise.all([h.api('POST', `/login-flows/${fid}/send-sms`, undefined, smsKey), h.api('POST', `/login-flows/${fid}/send-sms`, undefined, smsKey)]); assert.equal(a.statusCode, 200, a.body); assert.equal(b.statusCode, 200); assert.equal(h.fake.smsCalls, 1);
  assert.equal((await h.api('POST', `/login-flows/${fid}/send-sms`)).statusCode, 429);
});
test('a rejected credential exchange reports where login stopped', async t => {
  const fake = new FakeUpstream();
  fake.exchange = async () => { throw new Fault(502, 'UPSTREAM_ERROR', '官方暂时无法完成此操作', false, { upstreamRetcode: 1002 }); };
  const h = await harness(t, fake);
  const flow = (await h.api('POST', '/login-flows', { phone: '13900000001', countryCode: '+86' })).json().data;
  await h.api('POST', `/login-flows/${flow.id}/send-sms`);
  const response = await h.api('POST', `/login-flows/${flow.id}/submit-code`, { code: '012345' });
  assert.equal(response.statusCode, 502);
  assert.match(response.json().error.message, /获取签到凭据.*1002/);
  assert.equal((await h.api('GET', `/login-flows/${flow.id}`)).json().data.nextAction, 'restart');
});
test('official web QR confirmation binds a games-only account without returning credentials', async t => {
  const transport: typeof fetch = async input => {
    if (String(input).endsWith('/createQRLogin')) return Response.json({ retcode: 0, data: { url: 'https://user.mihoyo.com/login-platform/mobile.html?tk=synthetic&token_types=4', ticket: 'server-only-ticket' } });
    const headers = new Headers();
    headers.append('Set-Cookie', 'account_id_v2=100000001; Path=/');
    headers.append('Set-Cookie', 'account_mid_v2=synthetic-mid; Path=/');
    headers.append('Set-Cookie', 'cookie_token_v2=v2_synthetic-cookie; Path=/; Max-Age=3600');
    return Response.json({ retcode: 0, data: { status: 'Confirmed' } }, { headers });
  };
  const games: GameUpstream = {
    gameRoles: async credentials => { assert.equal(credentials.cookieToken, 'v2_synthetic-cookie'); return []; },
    gameInfo: async () => { throw Error('Unexpected game info request'); },
    gameSign: async () => { throw Error('Unexpected sign-in request'); }
  };
  const h = await harness(t, new FakeUpstream(), config(), games, new WebQrUpstream(1000, transport));
  const create = await h.api('POST', '/qr-logins', {});
  assert.equal(create.statusCode, 201); assert.doesNotMatch(create.body, /server-only-ticket/);
  const path = `/qr-logins/${create.json().data.id}/poll`;
  const poll = await h.api('POST', path);
  assert.equal(poll.statusCode, 200); assert.doesNotMatch(poll.body, /v2_synthetic|server-only-ticket/);
  const { accountId, state } = poll.json().data;
  assert.equal(state, 'completed');
  assert.deepEqual(h.accounts.get(accountId).taskKinds, ['game_sign']);
  assert.equal(h.accounts.get(accountId).autoRefresh, false);
  assert.equal((await h.api('POST', path)).json().data.accountId, accountId);
});
test('web SMS binds with the issued session and does not exchange an app token', async t => {
  const seen: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const route = new URL(String(input)).pathname;
    seen.push(route);
    assert.equal(new Headers(init?.headers).get('x-rpc-client_type'), '4');
    assert.doesNotMatch(String(init?.body), /13900000001/);
    if (route.endsWith('createLoginCaptcha')) return Response.json({ retcode: 0, data: { countdown: 60 } });
    assert.match(route, /\/web\/loginByMobileCaptcha$/);
    assert.equal(JSON.parse(String(init?.body)).captcha, '012345');
    const headers = new Headers();
    headers.append('Set-Cookie', 'account_mid_v2=synthetic-mid; Path=/');
    headers.append('Set-Cookie', 'cookie_token_v2=v2_synthetic-cookie; Path=/; Max-Age=3600');
    return Response.json({ retcode: 0, data: { user_info: { aid: '100000001', mid: 'synthetic-mid' } } }, { headers });
  };
  const web = new MihoyoUpstream(1000, transport);
  const fake = new FakeUpstream();
  fake.sendSms = web.sendSms.bind(web);
  fake.login = (phone, code, actionType = 'login', device = { id: randomUUID() }, proof) => web.login(phone, code, actionType, device, proof);
  const games: GameUpstream = {
    gameRoles: async credentials => { assert.equal(credentials.source, 'web_sms'); return []; },
    gameInfo: async () => { throw Error('Unexpected game info request'); },
    gameSign: async () => { throw Error('Unexpected sign-in request'); }
  };
  const h = await harness(t, fake, config(), games);
  const flow = (await h.api('POST', '/login-flows', { phone: '13900000001', countryCode: '+86' })).json().data;
  assert.equal((await h.api('POST', `/login-flows/${flow.id}/send-sms`)).json().data.state, 'awaiting_sms_code');
  const response = await h.api('POST', `/login-flows/${flow.id}/submit-code`, { code: '012345' });
  assert.equal(response.statusCode, 202, response.body);
  assert.equal(response.json().data.state, 'completed');
  assert.doesNotMatch(response.body, /v2_synthetic-cookie/);
  const account = h.accounts.get(response.json().data.accountId);
  assert.deepEqual(account.taskKinds, ['game_sign']);
  assert.equal(account.phoneMasked, '139****0001');
  assert.equal(fake.exchanges.length, 0);
  assert.equal(seen.length, 2);
});
test('account A/B encryption and runs are isolated; success is reconciled and not repeated', async t => {
  const h = await harness(t), a = await h.bind(), b = await h.bind('13900000002');
  const body = { communityIds: [2], taskKinds: ['community_sign'] };
  const ra = await h.api('POST', `/accounts/${a.id}/runs`, body), rb = await h.api('POST', `/accounts/${b.id}/runs`, body); assert.equal(ra.statusCode, 202, ra.body); assert.equal(rb.statusCode, 202, rb.body);
  await h.worker.tick();
  const ar = (await h.api('GET', '/runs/' + ra.json().data.id)).json().data, br = (await h.api('GET', '/runs/' + rb.json().data.id)).json().data;
  assert.equal(ar.state, 'succeeded'); assert.equal(br.state, 'succeeded'); assert.equal(ar.confirmedRewardPoints, 30); assert.deepEqual(new Set(h.fake.signCalls), new Set([a.uid, b.uid]));
  const duplicate = await h.api('POST', `/accounts/${a.id}/runs`, body); assert.equal(duplicate.json().data.id, ar.id); await h.worker.tick(); assert.equal(h.fake.signCalls.length, 2);
  const storageText = JSON.stringify(h.store.db.prepare('SELECT * FROM accounts').all()); assert.doesNotMatch(storageText, /v2_synthetic|synthetic-cookie|13900000001|13900000002/);
  const rowA = h.accounts.row(a.id), rowB = h.accounts.row(b.id); assert.throws(() => h.store.vault.open(rowA.private_json, `account:${b.id}:${rowB.credential_version}`));
  const missions = await h.api('GET', `/accounts/${a.id}/missions`); assert.equal(missions.json().data.totalPoints, 1030);
  assert.equal((await h.api('GET', '/dashboard')).json().data.todayConfirmedRewardPoints, 60);
  assert.equal((await h.api('GET', `/runs/${ar.id}/events?limit=1`)).json().data.items.length, 1);
});
test('community SMS grant preserves a working web session and joins its server schedule', async t => {
  const h = await harness(t);
  const credentials: Credentials = { aid: '100000001', mid: 'mid-100000001', stoken: '', ltoken: 'web-ltoken', cookieToken: 'web-cookie', cookieExpiresAt: null, source: 'web_sms' };
  const webDevice = { id: randomUUID() };
  const a = h.accounts.bind('13900000001', webDevice, credentials);
  const schedule = h.accounts.schedule(a.id);
  h.accounts.patchSchedule(a.id, { enabled: true, hour: 6, minute: 0, version: schedule.version });
  h.fake.missions = async c => {
    assert.equal(c.cookieToken, 'web-cookie');
    const completed = h.fake.signedAccounts.has(c.aid);
    return { total: completed ? 1030 : 1000, received: completed ? 30 : 0, canGet: 30, states: completed ? [{ mission_id: 58, mission_key: 'continuous_sign', happened_times: 1, process: 1, is_get_award: true }] : [] };
  };
  const response = await h.api('POST', '/login-flows', { phone: '13900000001', countryCode: '+86', mode: 'community', targetAccountId: a.id });
  const { id } = response.json().data;
  await h.api('POST', `/login-flows/${id}/send-sms`);
  const login = await h.api('POST', `/login-flows/${id}/submit-code`, { code: '012345' });
  assert.equal(login.statusCode, 202, login.body);
  assert.doesNotMatch(login.body, /synthetic|web-cookie/);
  assert.deepEqual(h.accounts.get(a.id).taskKinds, ['game_sign', 'community_sign']);
  assert.equal(h.accounts.get(a.id).communitySignSupported, true);
  assert.equal(h.accounts.schedule(a.id).enabled, true);
  assert.equal(h.accounts.private(a.id).device.id, webDevice.id);
  assert.notEqual(h.accounts.private(a.id).communityDevice?.id, webDevice.id);
  assert.equal(h.fake.exchanges.length, 0);
  const run = h.worker.create(a.id, { taskKinds: ['community_sign'], communityIds: [2] }, 'scheduled');
  await h.worker.tick();
  assert.equal(h.worker.run(run.id).confirmedRewardPoints, 30);
});
test('one App SMS verification obtains both credentials and schedules both tasks', async t => {
  const requests: string[] = [];
  const user = { aid: '100000001', mid: 'synthetic-mid' };
  const appToken = 'v2_synthetic-app', gameCookie = 'v2_synthetic-game';
  let deviceId: string | null = null;
  const transport: typeof fetch = async (input, init) => {
    const route = new URL(String(input)).pathname.split('/').at(-1)!;
    const headers = new Headers(init?.headers);
    requests.push(route);
    if (route === 'createLoginCaptcha') {
      deviceId = headers.get('x-rpc-device_id');
      return Response.json({ retcode: 0, data: { action_type: 'login', countdown: 60 } });
    }
    assert.ok(deviceId);
    assert.equal(headers.get('x-rpc-device_id'), deviceId);
    if (route === 'loginByMobileCaptcha') {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.captcha, '012345');
      return Response.json({ retcode: 0, data: { user_info: user, token: { token: appToken, token_type: 1 } } });
    }
    if (route === 'exchange') {
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init?.body)), { src_token: { token: appToken, token_type: 1 }, dst_token_type: 4, mid: user.mid });
      return Response.json({ retcode: 0, data: { user_info: user, token: { token: gameCookie, token_type: 4 }, expire_in_seconds: '172800' } });
    }
    assert.equal(route, 'getUserMissionsState');
    assert.match(headers.get('Cookie')!, /cookie_token_v2=v2_synthetic-game/);
    return Response.json({ retcode: 0, data: { states: [], total_points: 1000, already_received_points: 0, can_get_points: 30 } });
  };
  const upstream = new MihoyoUpstream(1000, transport), fake = new FakeUpstream();
  fake.sendSms = upstream.sendSms.bind(upstream);
  fake.login = upstream.login.bind(upstream);
  fake.exchange = (token, device) => upstream.exchange(token, device!);
  fake.missions = (credentials, device) => upstream.missions(credentials, device!);
  const gameRoles: GameUpstream['gameRoles'] = async (credentials, device) => {
    assert.equal(device.id, deviceId);
    assert.match(workingCookie(credentials), /cookie_token_v2=v2_synthetic-game/);
    return [];
  };
  const h = await harness(t, fake, config(), { gameRoles, gameInfo: async () => { throw Error('Unexpected game check'); }, gameSign: async () => { throw Error('Unexpected write'); } });
  const flow = (await h.api('POST', '/login-flows', { phone: '13900000001', countryCode: '+86', mode: 'community' })).json().data;
  await h.api('POST', '/login-flows/' + flow.id + '/send-sms');
  const done = await h.api('POST', '/login-flows/' + flow.id + '/submit-code', { code: '012345' });
  assert.equal(done.statusCode, 202, done.body);
  assert.equal(done.json().data.state, 'completed');
  assert.doesNotMatch(done.body, /v2_synthetic/);
  const accountId = done.json().data.accountId;
  const account = h.accounts.get(accountId);
  assert.deepEqual(account.taskKinds, ['community_sign', 'game_sign']);
  assert.equal(account.communitySignSupported, true);
  assert.equal(account.credential.expirySource, 'exchange_expires_in');
  assert.equal(h.accounts.schedule(accountId).enabled, true);
  assert.deepEqual(requests, ['createLoginCaptcha', 'loginByMobileCaptcha', 'exchange', 'getUserMissionsState']);
  fake.missions = async credentials => {
    assert.equal(credentials.cookieToken, gameCookie);
    const signed = fake.signedAccounts.has(user.aid);
    return { total: signed ? 1030 : 1000, received: signed ? 30 : 0, canGet: 30, states: signed ? [{ mission_id: 58, mission_key: 'continuous_sign', happened_times: 1, process: 1, is_get_award: true }] : [] };
  };
  const run = h.worker.create(accountId, { communityIds: [2], taskKinds: account.taskKinds }, 'scheduled');
  await h.worker.tick();
  assert.equal(h.worker.run(run.id).confirmedRewardPoints, 30);
});
test('daily check-in still runs when the official task record only appears after completion', async t => {
  const h = await harness(t), a = await h.bind();
  const missions = h.fake.missions.bind(h.fake);
  h.fake.missions = async credentials => {
    const state = await missions(credentials);
    if (!h.fake.signedAccounts.has(credentials.aid)) state.states = [];
    return state;
  };
  const response = await h.api('POST', `/accounts/${a.id}/runs`, { communityIds: [2], taskKinds: ['community_sign'] });
  assert.equal(response.statusCode, 202, response.body);
  await h.worker.tick();
  const run = h.worker.run(response.json().data.id);
  assert.equal(run.steps[0]?.state, 'succeeded');
  assert.equal(run.confirmedRewardPoints, 30);
  assert.equal(h.fake.signCalls.length, 1);
  const snapshot = (await h.api('GET', `/accounts/${a.id}/missions`)).json().data;
  assert.equal(snapshot.missions[0].key, 'continuous_sign');
  assert.equal(snapshot.missions[0].rewardClaimed, true);
});
test('unknown write result never retries blindly, even on explicit retry', async t => {
  const h = await harness(t), a = await h.bind(); h.fake.unknownWrite = true;
  const run = await h.api('POST', `/accounts/${a.id}/runs`, { communityIds: [2], taskKinds: ['community_sign'] }); await h.worker.tick();
  const first = h.worker.run(run.json().data.id); assert.equal(first.state, 'outcome_unknown'); assert.equal(h.fake.signCalls.length, 1);
  const retry = await h.api('POST', `/runs/${first.id}/retry`); assert.equal(retry.statusCode, 202, retry.body); await h.worker.tick(); assert.equal(h.worker.run(retry.json().data.id).state, 'outcome_unknown'); assert.equal(h.fake.signCalls.length, 1);
});
test('sign verification suspends only its account and resumes after synthetic human proof', async t => {
  const h = await harness(t), a = await h.bind(); h.fake.signCaptcha = true;
  const run = await h.api('POST', `/accounts/${a.id}/runs`, { communityIds: [2], taskKinds: ['community_sign'] }); await h.worker.tick();
  const waiting = h.worker.run(run.json().data.id); assert.equal(waiting.state, 'awaiting_verification');
  const challenge = await h.api('POST', `/challenges/${waiting.challengeId}/submit`, { version: 'gt4', result: { lot_number: 'synthetic-lot', captcha_output: 'synthetic-output', pass_token: 'synthetic-proof', gen_time: '1' } }); assert.equal(challenge.statusCode, 200, challenge.body);
  assert.equal(h.worker.run(waiting.id).state, 'succeeded');
});
test('credential updates, versions, preferences, schedules and cancellation follow the contract', async t => {
  const h = await harness(t), a = await h.bind();
  const op = await h.api('POST', `/accounts/${a.id}/credential-operations`, { kind: 'refresh_cookie' }); assert.equal(op.statusCode, 202, op.body); await h.worker.tick(); assert.equal((await h.api('GET', '/credential-operations/' + op.json().data.id)).json().data.state, 'succeeded');
  const view = h.accounts.get(a.id); assert.equal((await h.api('PATCH', `/accounts/${a.id}`, { version: view.version - 1, remark: 'conflict' })).statusCode, 409);
  assert.equal((await h.api('PATCH', `/accounts/${a.id}`, { version: view.version, taskKinds: ['like_posts'] })).statusCode, 422);
  assert.equal((await h.api('PATCH', `/accounts/${a.id}`, { version: view.version, remark: 'demo' })).statusCode, 200);
  const schedule = await h.api('GET', `/accounts/${a.id}/schedule`); assert.equal(schedule.json().data.enabled, false);
  const updated = await h.api('PATCH', `/accounts/${a.id}/schedule`, { version: 1, enabled: true, hour: 6, minute: 30 }); assert.equal(updated.statusCode, 200, updated.body);
  const r = await h.api('POST', `/accounts/${a.id}/runs`, { communityIds: [2], taskKinds: ['community_sign'] }); const canceled = await h.api('POST', '/runs/' + r.json().data.id + '/cancel'); assert.equal(canceled.json().data.state, 'canceled');
  assert.equal((await h.api('POST', `/accounts/${a.id}/missions/refresh`)).statusCode, 200);
  const settings = await h.api('PATCH', '/settings/system', { version: 1, pauseScheduler: true }); assert.equal(settings.statusCode, 200); assert.equal((await h.api('GET', `/accounts/${a.id}/schedule`)).json().data.nextRunAt, null);
  assert.equal((await h.api('GET', '/capabilities')).json().data.rootCredentialRenewal, false);
  assert.equal((await h.api('DELETE', '/accounts/' + a.id)).statusCode, 200);
  assert.equal((await h.api('GET', '/accounts/' + a.id)).statusCode, 404);
});
test('SMTP secret is write-only; explicit test uses saved config and notification event deduplication', async t => {
  const h = await harness(t);
  assert.equal((await h.api('POST', '/notifications/tests')).statusCode, 409);
  const settings = await h.api('PATCH', '/settings/notifications', { version: 1, enabled: true, smtpHost: 'smtp.example.invalid', smtpPort: 465, smtpSecurity: 'ssl', smtpUsername: 'demo@example.invalid', smtpPassword: 'synthetic-smtp-password', fromAddress: 'demo@example.invalid', toAddress: 'owner@example.invalid' }); assert.equal(settings.statusCode, 200, settings.body); assert.doesNotMatch(settings.body, /synthetic-smtp-password/);
  const keep = await h.api('PATCH', '/settings/notifications', { version: 2, smtpPassword: null, policy: 'every_run' }); assert.equal(keep.json().data.smtpPasswordConfigured, true);
  const mail = await h.api('POST', '/notifications/tests'); assert.equal(mail.statusCode, 202, mail.body); await h.worker.tick(); const done = await h.api('GET', '/notifications/tests/' + mail.json().data.id); assert.equal(done.json().data.state, 'succeeded'); assert.equal(h.sentMail.length, 1);
  h.notifications.queue('one-event', 'subject', 'message'); h.notifications.queue('one-event', 'subject', 'message'); await h.worker.tick(); assert.equal(h.sentMail.length, 2);
});
test('durable data survives restart, root key mismatch fails closed, unresolved jobs reconcile', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'miyoushe-backend-test-')); let second: Awaited<ReturnType<typeof buildApp>> | undefined;
  t.after(async () => { await second?.app.close(); const target = resolve(dir); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('miyoushe-backend-test-')); rmSync(target, { recursive: true, force: true }); }); const cfg = config(join(dir, 'app.sqlite'));
  const fake = new FakeUpstream(), first = await buildApp(cfg, { upstream: fake, startWorker: false });
  const c = await fake.exchange(await fake.login('13900000001', '012345')); const a = first.accounts.bind('13900000001', { id: randomUUID() }, c);
  const run = first.worker.create(a.id, { communityIds: [2], taskKinds: ['community_sign'] }); run.state = 'running'; run.steps[0]!.state = 'running'; first.store.put('run', run.id, run); await first.app.close();
  assert.doesNotMatch(readFileSync(cfg.databasePath).toString(), /synthetic-cookie|v2_synthetic/);
  await assert.rejects(buildApp({ ...cfg, key: randomBytes(32) }, { startWorker: false }), /key/);
  second = await buildApp(cfg, { upstream: fake, startWorker: false }); assert.equal(second.accounts.get(a.id).uid, a.uid); await second.worker.tick(); assert.equal(second.worker.run(run.id).state, 'outcome_unknown'); assert.equal(fake.signCalls.length, 0);
});
test('Shanghai day boundaries and schedule generation are independent of host timezone', () => {
  assert.equal(day(Date.parse('2026-10-23T16:00:00Z')), '2026-10-24');
  assert.equal(nextSchedule(6, 0, Date.parse('2026-10-23T23:00:00+08:00')), '2026-10-23T22:00:00.000Z');
});
test('production adapter detects aigis, restricts identity, and does not follow redirects or leak raw messages', async () => {
  let seen: RequestInit | undefined;
  const transport = (async (_url: string | URL | Request, init?: RequestInit) => { seen = init; return new Response(JSON.stringify({ retcode: -3101, message: 'sensitive-upstream-text', data: null }), { headers: { 'x-rpc-aigis': JSON.stringify({ session_id: 'synthetic-session', data: JSON.stringify({ gt: 'synthetic-captcha', use_v4: true, risk_type: 'slide', success: 1 }) }) } }); }) as typeof fetch;
  const u = new MihoyoUpstream(1000, transport);
  await assert.rejects(u.sendSms('13900000001', { id: randomUUID() }), NeedCaptcha); assert.equal(seen!.redirect, 'error'); assert.doesNotMatch(String(seen!.body), /13900000001/);
});
test('root expiry stops automatic recovery; relogin identity mismatch cannot replace credentials', async t => {
  const h = await harness(t), a = await h.bind(); h.fake.expiredRoot = true;
  const op = await h.api('POST', `/accounts/${a.id}/credential-operations`, { kind: 'refresh_cookie' }); await h.worker.tick();
  assert.equal(h.worker.operation(op.json().data.id).state, 'failed'); assert.equal(h.accounts.get(a.id).status, 'reauth_required');
  assert.equal(h.accounts.get(a.id).credential.rootExpiresAt, null); const exchanges = h.fake.exchanges.length; await h.worker.tick(); assert.equal(h.fake.exchanges.length, exchanges);
  h.fake.expiredRoot = false;
  const created = await h.api('POST', '/login-flows', { phone: '13900000002', countryCode: '+86', targetAccountId: a.id }); const fid = created.json().data.id;
  await h.api('POST', `/login-flows/${fid}/send-sms`); const mismatch = await h.api('POST', `/login-flows/${fid}/submit-code`, { code: '012345' }); assert.equal(mismatch.statusCode, 409); assert.equal(mismatch.json().error.code, 'ACCOUNT_IDENTITY_MISMATCH'); assert.equal(h.accounts.private(a.id).credentials.aid, a.uid);
});
test('durable schedules do not run yesterday tasks early; overdue today schedule fires once', async t => {
  const h = await harness(t), a = await h.bind(); let now = Date.parse('2026-10-23T12:00:00Z'); t.mock.method(Date, 'now', () => now);
  h.store.put('schedule', a.id, { accountId: a.id, enabled: true, hour: 21, minute: 0, timezone: 'Asia/Shanghai', jitterMaxMinutes: 10, nextRunAt: '2026-10-22T13:00:00Z', version: 2 });
  await h.worker.tick(); assert.equal(h.fake.signCalls.length, 0);
  assert.equal(day(Date.parse(h.store.get<Api['Schedule']>('schedule', a.id)!.nextRunAt!)), '2026-10-23');
  now = Date.parse('2026-10-23T13:20:00Z'); await h.worker.tick(); assert.equal(h.fake.signCalls.length, 1); now += 60000; await h.worker.tick(); assert.equal(h.fake.signCalls.length, 1);
  assert.equal(h.store.all<Api['Run']>('run')[0]!.source, 'scheduled');
});
test('flow cancellation and expiry, snapshot GET purity, list pagination and saved config queries', async t => {
  const h = await harness(t), a = await h.bind(); const before = h.fake.reads.length;
  const snapshot = await h.api('GET', `/accounts/${a.id}/missions`); assert.equal(snapshot.json().data.fetchedAt, null); assert.equal(h.fake.reads.length, before);
  const list = await h.api('GET', '/accounts?limit=1&enabled=true'); assert.equal(list.statusCode, 200, list.body); assert.equal(list.json().data.items[0].id, a.id);
  const f = await h.api('POST', '/login-flows', { phone: '13900000001', countryCode: '+86' }); const fid = f.json().data.id;
  assert.equal((await h.api('DELETE', '/login-flows/' + fid)).json().data.state, 'canceled'); assert.equal((await h.api('POST', `/login-flows/${fid}/send-sms`)).statusCode, 409);
  assert.equal((await h.api('GET', '/runs?limit=1')).statusCode, 200); assert.equal((await h.api('GET', '/settings/system')).statusCode, 200); assert.equal((await h.api('GET', '/settings/notifications')).statusCode, 200);
  const expired = await h.api('POST', '/login-flows', { phone: '13900000002', countryCode: '+86' }); const advance = Date.now() + 660000; t.mock.method(Date, 'now', () => advance); assert.equal((await h.api('GET', '/login-flows/' + expired.json().data.id)).statusCode, 410);
});
test('online backup is consistent and second backend is refused while the first owns the database', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'miyoushe-backend-test-')), cfg = config(join(dir, 'main.sqlite'));
  const h = await buildApp(cfg, { upstream: new FakeUpstream(), startWorker: false });
  t.after(async () => { await h.app.close(); const target = resolve(dir); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('miyoushe-backend-test-')); rmSync(target, { recursive: true, force: true }); });
  await assert.rejects(buildApp(cfg, { startWorker: false }), /Another backend/);
  const backupPath = join(dir, 'snapshot.sqlite'); await h.store.backup(backupPath);
  const db = new DatabaseSync(backupPath, { readOnly: true }); try { assert.equal((db.prepare('SELECT count(*) AS n FROM schema_migrations').get() as { n: number }).n, 1); } finally { db.close(); }
});
class FakeGames implements GameUpstream {
  calls: string[] = []; reads: string[] = []; signed = new Set<string>(); unknown = false; captcha = false; failUid = ''; roles: BoundRole[] = [
    { gameBiz: 'hk4e_cn', uid: '100000011', region: 'cn_gf01', regionName: '天空岛', nickname: '测试角色一', level: 60 },
    { gameBiz: 'hk4e_cn', uid: '100000012', region: 'cn_gf01', regionName: '天空岛', nickname: '测试角色二', level: 50 },
    { gameBiz: 'hkrpg_cn', uid: '100000013', region: 'prod_gf_cn', regionName: '星穹列车', nickname: '测试角色三', level: 70 }
  ];
  async gameRoles(c: Credentials) { this.reads.push(c.aid); return this.roles; }
  async gameInfo(c: Credentials, _d: Device, r: BoundRole): Promise<GameInfo> { this.reads.push(c.aid); return { signed: this.signed.has(c.aid + ':' + roleId(r)), totalSignDays: this.signed.has(c.aid + ':' + roleId(r)) ? 5 : 4, firstBind: false, reward: { name: '游戏材料', count: 3, icon: null } }; }
  async gameSign(c: Credentials, _d: Device, r: BoundRole, proof?: string) {
    this.calls.push(c.aid + ':' + roleId(r));
    if (this.captcha && proof !== 'game-verified') throw new NeedCaptcha({ version: 'gt3', config: { captchaId: 'synthetic-game-gt', challenge: 'synthetic-game-challenge', newCaptcha: true, offline: false, product: 'bind', language: 'zho', riskType: null, userInfo: null }, verify: async () => 'game-verified' });
    if (this.unknown) throw new Fault(502, 'UPSTREAM_OUTCOME_UNKNOWN', '模拟游戏签到写入超时');
    if (r.uid === this.failUid) throw new Fault(502, 'UPSTREAM_ERROR', '模拟单角色失败');
    this.signed.add(c.aid + ':' + roleId(r)); return { retcode: 0 };
  }
}
async function gameHarness(t: test.TestContext) { const games = new FakeGames(), h = await harness(t, new FakeUpstream(), config(), games), a = await h.bind(); const patched = await h.api('PATCH', `/accounts/${a.id}`, { version: a.version, taskKinds: ['community_sign', 'game_sign'] }); assert.equal(patched.statusCode, 200, patched.body); return { ...h, gamesFake: games, a }; }

test('scheduled games finish before community verification and remain complete after expiry and manual recovery', async t => {
  const h = await gameHarness(t);
  let now = Date.parse('2026-12-15T06:20:00+08:00');
  t.mock.method(Date, 'now', () => now);
  h.fake.signCaptcha = true;
  h.store.put('schedule', h.a.id, { ...h.accounts.schedule(h.a.id), enabled: true, nextRunAt: iso(now - 1200000) });
  await h.worker.tick();
  const scheduled = h.store.all<Api['Run']>('run')[0]!;
  assert.equal(scheduled.state, 'awaiting_verification');
  assert.equal(h.challenges.get(scheduled.challengeId!).purpose, 'community_sign');
  assert.deepEqual(scheduled.steps.filter(s => s.taskKind === 'game_sign').map(s => s.state), Array(3).fill('succeeded'));
  assert.equal(h.gamesFake.calls.length, 3);
  now += 301000;
  assert.equal((await h.api('GET', '/challenges/' + scheduled.challengeId)).statusCode, 410);
  assert.equal(h.worker.run(scheduled.id).state, 'partially_succeeded');
  assert.equal(h.worker.run(scheduled.id).error?.code, 'CHALLENGE_EXPIRED');
  assert.equal((await h.api('GET', '/dashboard')).json().data.mysNeedsAttention, true);
  const path = '/accounts/' + h.a.id + '/runs';
  const request = { communityIds: [2], taskKinds: ['community_sign'], gameRoleIds: [] };
  const first = (await h.api('POST', path, request)).json().data;
  await h.worker.tick();
  const waiting = h.worker.run(first.id);
  const submit = { version: 'gt4', result: { lot_number: 'synthetic-lot', captcha_output: 'synthetic-output', pass_token: 'bad', gen_time: '1' } };
  assert.equal((await h.api('POST', '/challenges/' + waiting.challengeId + '/submit', submit)).statusCode, 422);
  now += 301000;
  await h.worker.tick();
  assert.equal(h.accounts.get(h.a.id).activeRunId, null);
  const retry = (await h.api('POST', path, request)).json().data;
  assert.equal(retry.parentRunId, first.id);
  assert.equal((await h.api('POST', path, request)).json().data.id, retry.id);
  await h.worker.tick();
  const next = h.worker.run(retry.id);
  assert.notEqual(next.challengeId, waiting.challengeId);
  submit.result.pass_token = 'synthetic-proof';
  const result = await h.api('POST', '/challenges/' + next.challengeId + '/submit', submit);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(h.worker.run(next.id).confirmedRewardPoints, 30);
  assert.equal((await h.api('GET', '/dashboard')).json().data.mysNeedsAttention, false);
  assert.equal(h.gamesFake.calls.length, 3);
});

test('a separate game run can proceed while a community challenge is pending', async t => {
  const h = await gameHarness(t);
  h.fake.signCaptcha = true;
  const community = h.worker.create(h.a.id, { taskKinds: ['community_sign'], communityIds: [2] });
  await h.worker.tick();
  const waiting = h.worker.run(community.id);
  const games = h.worker.create(h.a.id, { taskKinds: ['game_sign'], communityIds: [] });
  await h.worker.tick();
  assert.equal(h.worker.run(games.id).state, 'succeeded');
  assert.equal(h.worker.run(community.id).challengeId, waiting.challengeId);
  assert.equal(h.fake.signCalls.length, 1);
  assert.equal(h.gamesFake.calls.length, 3);
});

test('community query outages cannot stop scheduled game rewards', async t => {
  const h = await gameHarness(t);
  h.fake.verifyFails = true;
  const run = h.worker.create(h.a.id, { taskKinds: ['community_sign', 'game_sign'], communityIds: [2] }, 'scheduled');
  await h.worker.tick();
  assert.equal(h.worker.run(run.id).state, 'partially_succeeded');
  assert.equal(h.gamesFake.calls.length, 3);
  assert.equal(h.fake.signCalls.length, 0);
});

test('community GT3 renewal fetches a fresh challenge and proof resumes only community signing', async t => {
  const h = await gameHarness(t);
  let issued = 0;
  const adapter = new MihoyoUpstream(1000, async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/createVerification')) return Response.json({ retcode: 0, data: { gt: 'synthetic-gt', challenge: 'challenge-' + ++issued } });
    if (path.endsWith('/verifyVerification')) {
      assert.equal(JSON.parse(String(options?.body)).geetest_challenge, 'challenge-2');
      return Response.json({ retcode: 0, data: { challenge: 'synthetic-proof' } });
    }
    assert.ok(path.endsWith('/signIn'));
    if (new Headers(options?.headers).get('x-rpc-challenge') !== 'synthetic-proof') return Response.json({ retcode: 1034 });
    h.fake.signedAccounts.add(h.a.uid);
    h.fake.balances.set(h.a.uid, 1030);
    return Response.json({ retcode: 0, data: { points: 30 } });
  });
  h.fake.sign = adapter.sign.bind(adapter);
  const run = h.worker.create(h.a.id, { communityIds: [2], taskKinds: ['community_sign', 'game_sign'] });
  await h.worker.tick();
  const reads = h.gamesFake.reads.length;
  const old = h.worker.run(run.id).challengeId!;
  const renewed = await h.api('POST', '/challenges/' + old + '/renew');
  assert.equal(renewed.statusCode, 200, renewed.body);
  const challenge = renewed.json().data;
  assert.equal(challenge.config.challenge, 'challenge-2');
  assert.equal((await h.api('POST', '/challenges/' + old + '/renew')).statusCode, 409);
  const result = await h.api('POST', '/challenges/' + challenge.id + '/submit', {
    version: 'gt3', result: { geetest_challenge: 'challenge-2', geetest_validate: 'synthetic-proof', geetest_seccode: 'synthetic-proof|jordan' }
  });
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(h.worker.run(run.id).state, 'succeeded');
  assert.equal(h.worker.run(run.id).confirmedRewardPoints, 30);
  assert.equal(h.gamesFake.reads.length, reads);
  assert.equal(h.gamesFake.calls.length, 3);
});

test('game roles cache GET is pure; same-game roles sign independently despite completed MiYouBi; rewards stay separate', async t => {
  const h = await gameHarness(t); h.fake.signedAccounts.add(h.a.uid);
  assert.deepEqual((await h.api('GET', `/accounts/${h.a.id}/game-roles`)).json().data.roles, []); assert.equal(h.gamesFake.reads.length, 0);
  const roles = await h.api('POST', `/accounts/${h.a.id}/game-roles/refresh`); assert.equal(roles.statusCode, 200, roles.body); assert.equal(roles.json().data.roles.length, 3);
  const create = await h.api('POST', `/accounts/${h.a.id}/runs`, { communityIds: [2], taskKinds: ['community_sign', 'game_sign'] }); assert.equal(create.statusCode, 202, create.body);
  await h.worker.tick(); const run = (await h.api('GET', '/runs/' + create.json().data.id)).json().data;
  assert.equal(run.state, 'succeeded'); assert.equal(run.steps.length, 4); assert.equal(run.confirmedRewardPoints, 0); assert.equal(h.fake.signCalls.length, 0); assert.equal(h.gamesFake.calls.length, 3);
  assert.equal(run.steps.filter((s: Api['RunStep']) => s.taskKind === 'game_sign' && s.rewards?.[0]?.count === 3).length, 3);
  assert.equal((h.store.db.prepare("SELECT count(*) AS n FROM daily_claims WHERE task_kind LIKE 'game_sign:%'").get() as any).n, 3);
  await h.api('POST', `/accounts/${h.a.id}/runs`, { communityIds: [], taskKinds: ['game_sign'] }); await h.worker.tick(); assert.equal(h.gamesFake.calls.length, 3);
});

test('game-only schedules do not depend on community APIs; role selection and account ownership are enforced', async t => {
  const h = await gameHarness(t), b = await h.bind('13900000002'); h.fake.verifyFails = true;
  const a = h.accounts.get(h.a.id); h.accounts.patch(a.id, { version: a.version, taskKinds: ['game_sign'], communityIds: [], gameRoleIds: [roleId(h.gamesFake.roles[1]!)] });
  h.store.put('schedule', a.id, { ...h.accounts.schedule(a.id), enabled: true, nextRunAt: iso(Date.now() - 1200000) });
  await h.worker.tick(); const r = h.store.all<Api['Run']>('run').find(x => x.accountId === a.id)!; assert.equal(r.state, 'succeeded'); assert.equal(r.steps.length, 1); assert.equal(r.source, 'scheduled'); assert.equal(h.gamesFake.calls[0], a.uid + ':' + roleId(h.gamesFake.roles[1]!));
  assert.ok(!h.gamesFake.reads.includes(b.uid)); assert.equal(h.fake.signCalls.length, 0);
  const invalid = await h.api('POST', `/accounts/${a.id}/runs`, { communityIds: [], taskKinds: ['game_sign'], gameRoleIds: ['game_not_owned'] }); await h.worker.tick(); assert.equal(h.worker.run(invalid.json().data.id).state, 'failed'); assert.equal(h.gamesFake.calls.length, 1);
});

test('unknown game writes are reconciled without replay; manual game captcha resumes only its role', async t => {
  const h = await gameHarness(t), selected = [roleId(h.gamesFake.roles[0]!)]; h.gamesFake.unknown = true;
  const input = { communityIds: [], taskKinds: ['game_sign'], gameRoleIds: selected };
  const response = await h.api('POST', `/accounts/${h.a.id}/runs`, input); await h.worker.tick(); const failed = h.worker.run(response.json().data.id); assert.equal(failed.state, 'outcome_unknown');
  const retry = await h.api('POST', '/runs/' + failed.id + '/retry'); await h.worker.tick(); assert.equal(h.worker.run(retry.json().data.id).state, 'outcome_unknown'); assert.equal(h.gamesFake.calls.length, 1);
  h.gamesFake.unknown = false; h.gamesFake.captcha = true;
  const second = await h.api('POST', `/accounts/${h.a.id}/runs`, { ...input, gameRoleIds: [roleId(h.gamesFake.roles[1]!)] }); await h.worker.tick(); const pending = h.worker.run(second.json().data.id); assert.equal(pending.state, 'awaiting_verification'); assert.equal(pending.confirmedRewardPoints, 0);
  const challenge = (await h.api('GET', '/challenges/' + pending.challengeId)).json().data; assert.equal(challenge.purpose, 'game_sign');
  const result = await h.api('POST', '/challenges/' + challenge.id + '/submit', { version: 'gt3', result: { geetest_challenge: 'synthetic-game-challenge', geetest_validate: 'synthetic-proof', geetest_seccode: 'synthetic-proof|jordan' } }); assert.equal(result.statusCode, 200, result.body);
  const done = h.worker.run(pending.id); assert.equal(done.state, 'succeeded'); assert.equal(done.steps[0]!.rewards?.[0]?.name, '游戏材料'); assert.equal(h.gamesFake.calls.length, 3);
});

test('game adapter does not mistake retcode 0 captcha for success and uses per-game official routes', async t => {
  const calls: { url: string; options: RequestInit }[] = []; let signed = false;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => { calls.push({ url: String(url), options }); return new Response(JSON.stringify({ retcode: 0, data: { success: signed ? 0 : 1, gt: 'synthetic-gt', challenge: 'synthetic-challenge' } }), { status: 200 }); });
  const client = new MihoyoGames(1000), credentials: Credentials = { aid: '100000001', mid: 'synthetic-mid', stoken: 'synthetic-st', ltoken: 'synthetic-lt', cookieToken: 'synthetic-cookie', cookieExpiresAt: null }, role: BoundRole = { gameBiz: 'nap_cn', uid: '100000011', region: 'prod_gf_cn', regionName: '新艾利都', nickname: '测试', level: 60 };
  await assert.rejects(client.gameSign(credentials, { id: 'synthetic-device' }, role), NeedCaptcha); assert.equal(calls.length, 1); assert.equal(calls[0]!.url, 'https://act-nap-api.mihoyo.com/event/luna/zzz/sign');
  assert.equal((calls[0]!.options.headers as any)['x-rpc-signgame'], 'zzz'); assert.deepEqual(JSON.parse(calls[0]!.options.body as string), { act_id: 'e202406242138391', region: role.region, uid: role.uid });
  signed = true; await client.gameSign(credentials, { id: 'synthetic-device' }, role, JSON.stringify({ geetest_challenge: 'synthetic-challenge', geetest_validate: 'synthetic-proof', geetest_seccode: 'synthetic-proof|jordan' })); assert.equal((calls[1]!.options.headers as any)['x-rpc-validate'], 'synthetic-proof');
});

test('cancel during role discovery prevents writes; cross-midnight game writes stay unconfirmed', async t => {
  const h = await gameHarness(t); let entered!: () => void, release!: () => void;
  const started = new Promise<void>(r => { entered = r; }), held = new Promise<void>(r => { release = r; });
  const list = h.gamesFake.gameRoles.bind(h.gamesFake);
  h.gamesFake.gameRoles = async c => { entered(); await held; return list(c); };
  const response = await h.api('POST', `/accounts/${h.a.id}/runs`, { communityIds: [], taskKinds: ['game_sign'] });
  const ticking = h.worker.tick(); await started; await h.api('POST', '/runs/' + response.json().data.id + '/cancel'); release(); await ticking;
  assert.equal(h.worker.run(response.json().data.id).state, 'canceled'); assert.equal(h.gamesFake.calls.length, 0);
  let now = Date.parse('2026-10-26T15:59:59.500Z'); t.mock.method(Date, 'now', () => now);
  const sign = h.gamesFake.gameSign.bind(h.gamesFake);
  h.gamesFake.gameSign = async (...args) => { const result = await sign(...args); now += 1000; return result; };
  const second = await h.api('POST', `/accounts/${h.a.id}/runs`, { communityIds: [], taskKinds: ['game_sign'], gameRoleIds: [roleId(h.gamesFake.roles[0]!)] });
  await h.worker.tick(); const r = h.worker.run(second.json().data.id);
  assert.equal(r.state, 'outcome_unknown'); assert.deepEqual(r.steps[0]!.rewards, []); assert.equal(h.games.snapshot(h.a.id).stale, true); assert.equal(h.gamesFake.calls.length, 1);
});

test('TapTap submits form fields for signing and claiming, and reports missing fields without echoing secrets', () => {
  assert.equal(tapForm({ activity_code: 'summer-01' }), 'activity_code=summer-01');
  assert.equal(tapForm({ award_id: 937 }), 'award_id=937');
  assert.equal(tapForm({ activity_code: 'a+b&c' }), 'activity_code=a%2Bb%26c');
  const failure = tapFailure(400, 'check_in', '「activity_code」必填 sensitive-value');
  assert.match(failure.message, /签到失败.*400.*activity_code/);
  assert.doesNotMatch(failure.message, /sensitive-value|验证/);
  assert.match(tapFailure(400, 'v2/check-in-accept-award', '「award_id」必填').message, /领取礼包失败.*award_id/);
  assert.equal(tapFailure(401, 'check_in', null).code, 'ACCOUNT_REAUTH_REQUIRED');
  assert.equal(tapFailure(503, 'check_in', null).code, 'UPSTREAM_ERROR');
});

test('TapTap only uses Genshin activities and physical or directly delivered prizes never become codes', () => {
  assert.equal(discover('"check_in","签到","原神8.1版本签到活动","tap","/events/game-sign/next-id"'), 'next-id');
  assert.throws(() => discover('"check_in","签到","其他游戏签到","tap","/events/game-sign/wrong"'));
  const detail = { daily_check_in: { app_id: 168332, page_title: '原神活动', status: 1, enable: true }, history_sign_rewards: [{ award_id: 20 }] };
  const event = readEvent('next-id',detail);
  assert.throws(() => readEvent('wrong',{ ...detail, daily_check_in: { app_id: 4 } }));
  assert.deepEqual(readProgress(event, {daily_check_in: {check_in_button: {disabled:true,today_is_checked:true},
    check_in_log: {total_check_in_days:1},award_list:[20,25].map(award_id=>({award_id,status:1,disabled:false}))}}).claimable,[20]);
  const prize = { type: 2, title: '摩拉', expired_time: 1800979200 };
  assert.equal(readGift({ prize, code: 'ABCDEF12' }, true)?.expiresAt, iso(1800979200000));
  assert.equal(readGift({ prize, code: 'ABCDEF12', code_direct_delivery: {} }, true), null);
  assert.equal(readGift({ prize: { type: 1 }, code: 'ABCDEF12' }, true), null);
  assert.equal(readGift({ sn: 'SAMPLE12' }, false)?.code,'SAMPLE12');
});

test('TapTap version gifts only include received Genshin codes and do not infer expiry from the event', async t => {
  const gift = { app_id:168332, label:'《原神》8.1新版本礼包', is_received:true, sn:'VERSION123', expired_time:0 };
  const result = readVersionGifts({ activity_list: [
    { label_type:'check_in', game_number_list:[gift] },
    { label_type:'gift', end_time:1900000000, game_number_list:[
      gift, { ...gift, app_id:123 }, { ...gift, label:'原神预约礼包' }, { ...gift, is_received:false },
      { ...gift, sn:'***' }, { ...gift, can_delivery:true }
    ] }
  ] });
  assert.deepEqual(result, { gifts:[{ title:gift.label, code:gift.sn, expiresAt:null }], needsClaim:true });
  let version = result;
  const web: TapBrowser = {
    async login() { return { image:'test',session:async()=>({cookies:[],origins:[]}),close:async()=>{} }; },
    async open(_,receive) { receive(version);return null; }
  };
  const h=await harness(t,undefined,undefined,undefined,undefined,web);
  const manual=(await h.api('POST','/taptap/codes',{code:gift.sn})).json().data.codes[0];
  await h.api('PATCH','/taptap/codes/'+manual.id,{used:true});
  const login=(await h.api('POST','/taptap/login')).json().data;
  await h.api('POST','/taptap/login/'+login.id);
  await h.tap.run(false);
  const synced=(await h.api('POST','/taptap/sync')).json().data;
  assert.equal(synced.codes.length,1); assert.equal(synced.codes[0].source,'version');
  assert.equal(synced.codes[0].used,true); assert.equal(synced.codes[0].id,manual.id);
  version={gifts:[{...result.gifts[0]!,code:'VERSION124',title:'《原神》8.2新版本礼包'}],needsClaim:false};
  assert.equal((await h.tap.run(false)).codes.length,2);
  assert.equal((await h.tap.run(false)).codes.length,2);
});

test('TapTap QR, daily check-in, reward history, rollovers, paused scheduler and unknown writes', async t => {
  let signed = false, claimed = false, signs = 0, claims = 0, key = 'summer', lost = false;
  const state = { cookies: [], origins: [{origin:'https://www.taptap.cn',localStorage:[{name:'fake',value:'synthetic-session'}]}] };
  const gift = {code:'TESTREWARD1',title:'摩拉',expiresAt:null};
  const browser: TapBrowser = {
    async login(){return {image:'data:image/png;base64,dGVzdA==',session:async()=>state,close:async()=>{}};},
    async open(session) {
      assert.deepEqual(session,state);
      return {event:{key,title:key,duration:'本周',url:'https://www.taptap.cn/events/game-sign/'+key,active:true,awards:[21],total:1,grouped:true},
        read:async()=>({signed,days:Number(signed),disabled:signed,claimable:signed&&!claimed?[21]:[]}),
        sign:async()=>{signs++; if(lost)throw Error('lost response'); signed=true;},
        claim:async award=>{ assert.equal(award,21); claims++;claimed=true;return gift;},
        gifts:async()=>claimed?[gift]:[],session:async()=>state,close:async()=>{} };
    }
  };
  const h=await harness(t,undefined,undefined,undefined,undefined,browser);
  assert.equal((await h.app.inject('/api/v1/taptap')).statusCode,401);
  assert.equal((await h.api('GET','/taptap')).json().data.connected,false);
  assert.equal((await h.app.inject('/api/v1/taptap/records')).statusCode,401);
  h.store.put('tap','status',{enabled:false,activity:'previous',checkedAt:new Date().toISOString(),days:2,total:7,message:'历史结果'});
  new TapTap(h.accounts, browser);
  new TapTap(h.accounts, browser);
  const previous=(await h.api('GET','/taptap/records')).json().data.items;
  assert.equal(previous.length,1);
  assert.equal(previous[0].source,'snapshot');
  assert.equal(previous[0].gained,null);
  const qr=(await h.api('POST','/taptap/login')).json().data;
  await assert.rejects(h.tap.poll('another-session', qr.id));
  assert.equal((await h.api('POST','/taptap/login/'+qr.id)).json().data.state,'connected');
  const result=(await h.api('POST','/taptap/run')).json().data;
  assert.equal(result.codes.length,1);assert.equal(result.signed,true);
  assert.equal(signs,1);assert.equal(claims,1);
  await h.api('POST','/taptap/sync');
  const records=(await h.api('GET','/taptap/records?limit=1')).json().data;
  assert.equal(records.items[0].source,'sync');
  assert.equal(records.page.hasMore,true);
  const next=(await h.api('GET','/taptap/records?cursor='+records.page.nextCursor)).json().data;
  assert.ok(next.items.some((r: any)=>r.source==='login' && r.gained===1 && r.state==='succeeded'));
  const used=await h.api('PATCH','/taptap/codes/'+result.codes[0].id,{used:true});
  assert.equal(used.json().data.codes[0].used,true);
  assert.equal((await h.api('POST','/taptap/codes',{code:'testreward1'})).statusCode,409);
  assert.equal((await h.api('POST','/taptap/codes',{code:'BONUS2026'})).json().data.codes.length,2);
  const rows=h.store.db.prepare('SELECT json FROM documents WHERE kind LIKE ?').all('tap%');
  assert.doesNotMatch(JSON.stringify(rows),/synthetic-session|TESTREWARD1|BONUS2026/);
  key='winter';signed=false;claimed=false;lost=true;
  await h.api('PATCH','/taptap',{enabled:false});
  const future=Date.parse(day()+'T06:01:00+08:00')+86400000;
  await h.tap.tick(future);
  assert.equal(signs,1);
  await h.api('PATCH','/taptap',{enabled:true});
  await h.tap.tick(future-120000);
  assert.equal(signs,1);
  await h.tap.tick(future);
  assert.equal(signs,2);
  await h.tap.run(true);
  assert.equal(signs,2);
  assert.equal(h.tap.panel().activity,'winter');
  assert.equal(h.tap.panel().signed,false);
  assert.equal((await h.api('GET','/dashboard')).json().data.tapNeedsAttention,true);
  const history=(await h.api('GET','/taptap/records')).json().data.items;
  assert.ok(history.some((r: any)=>r.source==='scheduled' && r.state==='pending'));
  signed=true; claimed=true;
  await h.tap.run(false);
  assert.equal((await h.api('GET','/dashboard')).json().data.tapNeedsAttention,false);
  const detached=(await h.api('DELETE','/taptap')).json().data;
  assert.equal(detached.connected,false);assert.equal(detached.codes.length,2);
  assert.equal(h.store.get('tap','session'),undefined);
});

test('current inventory outranks replenishment, without promoting future batches to current stock', () => {
  const next = Math.floor(Date.now() / 1000) + 3600;
  const raw = { goods_id: 'stock', goods_name: '摩拉', type: 2, price: 1500, total: 3440, next_time: next, next_num: 4000, status: 'online' };
  const parse = (changes: Record<string, unknown>) => readGood({ ...raw, ...changes }, '原神');
  const available = parse({});
  assert.equal(available.stock, 3440);
  assert.equal(available.at, null);
  assert.equal(available.nextStock, 4000);
  assert.equal(available.nextAt, iso(next * 1000));
  const crystals = parse({ total: '618', next_time: 0, next_num: 0 });
  assert.equal(crystals.stock, 618);
  assert.equal(crystals.at, null);
  const scheduled = parse({ total: 0 });
  assert.equal(scheduled.stock, 0);
  assert.equal(scheduled.at, iso(next * 1000));
  assert.equal(scheduled.nextStock, 4000);
  const stale = parse({ total: 0, next_time: next - 7200 });
  assert.equal(stale.at, null);
  assert.equal(stale.stock, 0);
  assert.equal(stale.nextStock, null);
  assert.equal(parse({ total: undefined, next_time: 0 }).stock, null);
  assert.equal(parse({ total: 0, unlimit: true }).at, null);
  assert.equal(parse({ status: 'not_in_sell', sale_start_time: String(next + 60) }).at, iso((next + 60) * 1000));
});

test('public catalog works without automatic exchange, shares only product reads and skips the all group', async t => {
  const h = await harness(t), a = await h.bind(), b = await h.bind('13900000002');
  const calls: string[] = [];
  const directory = new MallWeb(1000, async (url, init) => {
    const game = new URL(String(url)).searchParams.get('game')!;
    calls.push(game);
    assert.equal(init?.method, 'GET');
    assert.equal(new Headers(init?.headers).has('cookie'), false);
    return Response.json({ retcode: 0, data: {
      games: [{ key: 'all', name: '全部商品' }, { key: 'hk4e', name: '原神' }],
      list: [{ goods_id: 'g1', goods_name: '演示道具', price: 1800, next_time: Math.floor(Date.now() / 1000) + 600, type: 2, total: 0, next_num: 30 }]
    } });
  });
  const mall = new Mall(h.accounts, h.fake, undefined, h.worker.locks, h.notifications, directory);
  const [first, second] = await Promise.all([mall.refresh(a.id), mall.refresh(b.id)]);
  assert.deepEqual(calls, ['', 'hk4e']);
  assert.equal(first.enabled, false);
  assert.equal(first.goods[0]!.game, '原神');
  assert.equal(first.goods[0]!.stock, 0);
  assert.equal(first.goods[0]!.nextStock, 30);
  assert.equal(second.account, b.nickname);
  assert.equal(h.fake.reads.length, 0);
  await assert.rejects(mall.preview(a.id, 'g1'), /未启用自动兑换/);
  assert.equal(h.store.all('mall_order').length, 0);
});

test('mall API scopes reservations to accounts and never repeats an ambiguous write', async t => {
  const raw = { goods_id: 'toy', goods_name: '演示徽章', price: 500, type: 1, total: 10, next_num: 0, next_time: 0, end: Math.floor(Date.now() / 1000) + 86400 };
  let writes = 0, sold = false, outcome = 'success', hasAddress = false;
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const ok = (data: unknown) => Response.json({ retcode: 0, message: 'OK', data });
    if (url.pathname.endsWith('/goods/list')) return ok({ games: [{ key: 'hk4e', name: '原神' }], list: [raw] });
    if (url.pathname.endsWith('/goods/detail')) return ok({ ...raw, total: sold ? 0 : raw.total, next_num: sold ? 10 : 0, next_time: sold ? Math.floor(Date.now() / 1000) + 3600 : 0 });
    if (url.pathname.endsWith('/address/list')) return ok({ list: !hasAddress ? [] : [{ id: 'private-id', connect_name: '收货人', connect_mobile: '13900000001', city_name: '示例市', addr_ext: 'private-street' }] });
    if (url.pathname.endsWith('/goods/exchange')) {
      writes++;
      assert.deepEqual(JSON.parse(String(init?.body)), { app_id: 1, point_sn: 'myb', goods_id: 'toy', exchange_num: 1, address_id: 'private-id' });
      if (outcome === 'timeout') throw Error('lost response');
      if (outcome === 'sold') { sold = true; return Response.json({ retcode: 123, message: '已售罄' }); }
      return ok({ order_id: 'example' });
    }
    throw Error('unexpected request');
  };
  const source = new MallWeb(1000, transport);
  const h = await harness(t, new FakeUpstream(), config(), undefined, undefined, undefined, source);
  const a = await h.bind(), b = await h.bind('13900000002');
  const path = '/accounts/' + a.id + '/mall';
  assert.equal((await h.api('POST', path + '/refresh')).json().data.goods.length, 1);
  const empty = (await h.api('POST', path + '/preview', { goodsId: 'toy' })).json().data;
  assert.deepEqual(empty.targets, []);
  assert.equal(empty.good.kind, 'address');
  const submit = (quote: string, targetId: string) => h.api('POST', path + '/orders', { goodsId: 'toy', quote, targetId, repeat: false });
  assert.equal((await submit(empty.quote, 'forged')).statusCode, 422);
  hasAddress = true;
  h.fake.balances.set(a.uid, 20);
  const poor = (await h.api('POST', path + '/preview', { goodsId: 'toy' })).json().data;
  assert.equal((await submit(poor.quote, poor.targets[0].id)).statusCode, 422);
  h.fake.balances.set(a.uid, 1000);
  assert.equal(h.mall.panel(a.id).orders.length, 0);
  async function reserve() {
    const quote = await h.api('POST', path + '/preview', { goodsId: 'toy' });
    assert.equal(quote.statusCode, 200, quote.body);
    assert.doesNotMatch(quote.body, /private-|13900000001/);
    const { targets, quote: key } = quote.json().data;
    const input = { goodsId: 'toy', quote: key, targetId: targets[0].id, repeat: true };
    const order = await h.api('POST', path + '/orders', input);
    assert.equal(order.statusCode, 200, order.body);
    assert.equal((await h.api('POST', path + '/orders', input)).statusCode, 422);
    return order.json().data as Api['MallOrder'];
  }
  const first = await reserve();
  assert.equal((await h.api('DELETE', '/accounts/' + b.id + '/mall/orders/' + first.id)).statusCode, 404);
  assert.equal((await h.api('DELETE', path + '/orders/' + first.id)).json().data.state, 'canceled');
  await h.mall.tick(); assert.equal(writes, 0);
  await reserve(); raw.price++; await h.mall.tick(); raw.price--;
  assert.equal(writes, 0);
  assert.match(h.mall.panel(a.id).orders[0]!.message, /价格/);
  const next = await reserve(); outcome = 'sold'; await h.mall.tick();
  assert.equal(writes, 1);
  assert.equal(h.mall.panel(a.id).orders[0]!.state, 'waiting');
  assert.ok(Date.parse(h.mall.panel(a.id).orders[0]!.good.at!) > Date.now());
  h.mall.cancel(a.id, next.id); sold = false;
  const lost = await reserve(); outcome = 'timeout';
  await Promise.all([h.mall.tick(), h.mall.tick()]); await h.mall.tick();
  assert.equal(writes, 2);
  assert.equal((await h.api('GET', path)).json().data.orders[0].state, 'unknown');
  h.store.put('mall_order', lost.id, { ...lost, state: 'submitting' });
  const recovered = new Mall(h.accounts, h.fake, source, h.worker.locks, h.notifications);
  await recovered.tick();
  assert.equal(recovered.panel(a.id).orders[0]!.state, 'unknown');
  assert.equal((await h.api('PATCH', path + '/orders/' + lost.id, { redeemed: true })).json().data.state, 'succeeded');
  assert.equal(writes, 2);
  assert.equal(h.mall.panel(b.id).orders.length, 0);
});

test('mall checks roles, balance and pause before submitting exactly one item', async t => {
  let writes = 0;
  const source = new MallWeb(1000, async (input, init) => {
    const path = new URL(String(input)).pathname;
    const raw = { goods_id: 'g', name: '测试道具', type: 2, game_biz: 'hk4e_cn', total: 12, next_time: Math.floor(Date.now() / 1000) + 3600, next_num: 100, price: 500 };
    const ok = (data: unknown) => Response.json({ retcode: 0, message: 'OK', data });
    if (path.endsWith('/goods/list')) return ok({ list: [raw] });
    if (path.endsWith('/goods/detail')) return ok(raw);
    if (path.endsWith('/getUserGameRolesByCookie')) return ok({ list: [{ game_biz: 'hk4e_cn', game_uid: '321', region: 'test', nickname: '演示' }] });
    if (path.endsWith('/goods/exchange')) {
      writes++;
      assert.equal(JSON.parse(String(init?.body)).uid, '321');
      return ok({ success: true });
    }
    throw Error(path);
  });
  const h = await harness(t, new FakeUpstream(), config(), undefined, undefined, undefined, source);
  const a = await h.bind();
  await h.mall.refresh(a.id);
  async function add() {
    const p = await h.mall.preview(a.id, 'g');
    assert.equal(p.good.at, null);
    assert.equal(p.good.stock, 12);
    h.mall.reserve(a.id, { goodsId: 'g', quote: p.quote, targetId: p.targets[0]!.id, repeat: false });
  }
  await add(); h.fake.balances.set(a.uid, 1);
  await h.mall.tick(); assert.equal(writes, 0);
  h.fake.balances.set(a.uid, 1000);
  await add();
  const original = h.accounts.settings.bind(h.accounts);
  h.accounts.settings = () => ({ ...original(), pauseScheduler: true });
  await h.mall.tick(); assert.equal(writes, 0);
  h.accounts.settings = original;
  await h.mall.tick(); await h.mall.tick();
  assert.equal(writes, 1);
  assert.equal(h.mall.panel(a.id).orders[0]!.state, 'succeeded');
});

test('scheduled exchange survives restart, can be canceled during checks, and never submits early', async t => {
  const good: Api['MallGood'] = { id: 'badge', price: 1, name: '示例头像', at: null, game: '米游社',
    stock: 0, nextStock: 3, unlimited: false, image: null, kind: 'account', end: null };
  const submitted: number[] = [];
  const target = { id: 'account', label: '当前账号' };
  const source: MallSource = {
    catalog: async () => [good],
    detail: async () => ({ good: { ...good }, biz: '', limited: false }),
    destinations: async () => [{ target, fields: {} }],
    submit: async () => { submitted.push(Date.now()); return 'succeeded'; }
  };
  const h = await harness(t, new FakeUpstream(), config(), undefined, undefined, undefined, source);
  const account = await h.bind();
  await h.mall.refresh(account.id);
  async function schedule() {
    good.at = iso(Date.now() + 300);
    const p = await h.mall.preview(account.id, good.id);
    return h.mall.reserve(account.id, { goodsId: good.id, targetId: target.id, quote: p.quote, repeat: false });
  }
  const cancel = await schedule(), work = h.mall.tick();
  h.mall.cancel(account.id, cancel.id);
  await work;
  assert.equal(submitted.length, 0);
  const scheduled = await schedule();
  const restart = new Mall(h.accounts, h.fake, source, h.worker.locks, h.notifications);
  await Promise.all([restart.tick(), restart.tick()]);
  assert.equal(submitted.length, 1);
  assert.ok(submitted[0]! >= Date.parse(scheduled.good.at!));
  assert.equal(restart.panel(account.id).orders[0]!.state, 'succeeded');
});

test('same-millisecond records keep insertion order for reservations and history', t => {
  const store = new Storage(config());
  t.after(() => store.close());
  const at = iso();
  store.put('mall_order', 'z', { id: 'first' }, at);
  store.put('mall_order', 'a', { id: 'second' }, at);
  assert.deepEqual(store.all('mall_order'), [{ id: 'second' }, { id: 'first' }]);
});

test('all contract operations have been exercised with schema-valid HTTP responses', () => {
  const expected = Object.values(spec.paths).flatMap((m: any) => Object.values(m).map((o: any) => o.operationId));
  assert.deepEqual(expected.filter((id: string) => !observedOperations.has(id)), []);
});
test('cancel during an in-flight write preserves both the cancellation and confirmed reward', async t => {
  const h = await harness(t), a = await h.bind();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(r => { entered = r; }), held = new Promise<void>(r => { release = r; });
  const original = h.fake.sign.bind(h.fake);
  h.fake.sign = async (...args) => { entered(); await held; return original(...args); };
  const response = await h.api('POST', `/accounts/${a.id}/runs`, { communityIds: [2], taskKinds: ['community_sign'] });
  const running = h.worker.tick(); await started;
  const canceled = await h.api('POST', '/runs/' + response.json().data.id + '/cancel'); assert.ok(canceled.json().data.cancelRequestedAt);
  release(); await running;
  const result = h.worker.run(response.json().data.id); assert.equal(result.state, 'canceled'); assert.equal(result.confirmedRewardPoints, 30); assert.ok(result.cancelRequestedAt); assert.equal(h.fake.signCalls.length, 1);
});
