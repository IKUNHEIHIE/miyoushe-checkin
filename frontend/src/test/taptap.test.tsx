import App from '../App';
import { setMockPreset } from './mockEngine';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiClient } from '../api/client';
import { TapPage } from '../pages/TapPage';
import type { TapPanel } from '../types/openapi';

const panel: TapPanel = {
  connected: true, enabled: true, paused: false, busy: false, activity: '原神测试签到', url: null,
  duration: '活动中', days: 1, total: 7, signed: true, checkedAt: null, message: '测试状态',
  codes: [{ id: 'gift', source: 'daily', title: '摩拉', code: 'EXAMPLE123', used: false, activity: '测试活动', receivedAt: '2026-10-22T00:00:00Z', expiresAt: null }]
};

it('版本礼包与每日签到并列展示，复制时只写入选中的版本码', async () => {
  const user = userEvent.setup();
  const version = { ...panel.codes[0], source: 'version' as const, title:'《原神》8.1新版本礼包',id:'version',code:'VERSION123' };
  vi.spyOn(apiClient,'getTapPanel').mockResolvedValue({data:{...panel,codes:[version,...panel.codes]},requestId:'test'});
  render(<MemoryRouter initialEntries={['/?platform=taptap']}><TapPage /></MemoryRouter>);
  const label = await screen.findByText('版本礼包 · 每版本一次');
  expect(screen.getByText('EXAMPLE123')).toBeVisible();
  const card = within(label.closest('article')!);
  expect(card.getByText('《原神》8.1新版本礼包')).toBeVisible();
  await user.click(card.getByRole('button',{name:'复制'}));
  expect(await navigator.clipboard.readText()).toBe('VERSION123');
});

it('复制兑换码不会标记已使用，手动标记后可筛选并撤销', async () => {
  const user = userEvent.setup();
  const saved = { ...panel, codes: panel.codes.map(c => ({ ...c })) };
  vi.spyOn(apiClient,'getTapPanel').mockImplementation(async () => ({data: saved,requestId:'test'}));
  const mark = vi.spyOn(apiClient,'markTapCode').mockImplementation(async (_,used) => {
    saved.codes = saved.codes.map(c => ({ ...c, used }));
    return { data: {...saved}, requestId:'test' };
  });
  render(<MemoryRouter initialEntries={['/?platform=taptap']}><TapPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button',{name:'复制'}));
  expect(await navigator.clipboard.readText()).toBe('EXAMPLE123');
  expect(mark).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button',{name:'标记已使用'}));
  expect(mark).toHaveBeenCalledWith('gift',true);
  const filter=screen.getByRole('checkbox');
  await user.click(filter);
  expect(screen.queryByText('EXAMPLE123')).toBeNull();
  await user.click(filter);
  await user.click(screen.getByRole('button',{name:'撤销标记'}));
  await waitFor(()=>expect(mark).toHaveBeenLastCalledWith('gift',false));
});

it('扫码连接与原有米游社账号独立，等待登录时只展示当前二维码', async () => {
  const user = userEvent.setup();
  const get = vi.spyOn(apiClient,'getTapPanel').mockResolvedValue({data:{ ...panel,connected:false,codes:[] },requestId:'test'});
  vi.spyOn(apiClient,'createTapLogin').mockResolvedValue({ data: {id:'tap',image:'data:image/png;base64,AAAA',state:'waiting',expiresAt:new Date(Date.now()+30000).toISOString()}, requestId:'test' });
  vi.spyOn(apiClient,'pollTapLogin').mockImplementation(async () => {
    get.mockResolvedValue({data:panel,requestId:'test'});
    return {data:{id:'tap',state:'connected',image:null,expiresAt:new Date(Date.now()+30000).toISOString()},requestId:'test'};
  });
  render(<MemoryRouter initialEntries={['/?platform=taptap']}><TapPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button',{name:'扫码开启自动签到'}));
  expect(await screen.findByAltText('TapTap 官方登录二维码')).toBeVisible();
  expect(await screen.findByText('EXAMPLE123')).toBeVisible();
  expect(screen.queryByAltText('TapTap 官方登录二维码')).toBeNull();
});

it('旧 TapTap 地址进入首页并跨菜单记住分类，切回米游社后不混用账号操作', async () => {
  window.localStorage.clear();
  window.history.replaceState({}, '', '/taptap');
  setMockPreset('default-ready');
  const user = userEvent.setup();
  vi.spyOn(apiClient, 'getTapPanel').mockResolvedValue({ data: panel, requestId: 'test' });
  vi.spyOn(apiClient, 'listTapRecords').mockResolvedValue({
    requestId: 'test', data: { items: [{ id: 'r', checkedAt: '2026-10-22T00:00:00Z', activity: '测试活动',
      state: 'snapshot', source: 'snapshot', days: 1, total: 7, gained: null, message: '测试状态' }],
    page: { nextCursor: null, hasMore: false } }
  });
  const view = render(<App />);
  expect(await screen.findByText('EXAMPLE123')).toBeVisible();
  expect(window.location.pathname).toBe('/');
  const nav = within(screen.getByRole('navigation', { name: '主导航' }));
  expect(nav.getAllByRole('link')).toHaveLength(4);
  expect(screen.queryByRole('button', { name: '退出 TapTap' })).toBeNull();
  await user.click(nav.getByText('账号管理'));
  expect(await screen.findByRole('button', { name: '退出 TapTap' })).toBeVisible();
  expect(screen.queryByText('EXAMPLE123')).toBeNull();
  await user.click(nav.getByText('签到记录'));
  expect(await screen.findByText('历史快照')).toBeVisible();
  await user.click(screen.getByRole('button', { name: '米游社' }));
  expect(await screen.findByLabelText('按账号筛选执行记录')).toBeVisible();
  await user.click(nav.getByText('签到首页'));
  expect(await screen.findByRole('button', { name: '添加米游社账号' })).toBeVisible();
  expect(window.localStorage.getItem('mys_platform')).toBe('miyoushe');
  view.unmount();
});

it('已记住 TapTap 时米游社记录深链仍打开原记录，异常提示只出现在另一平台', async () => {
  window.localStorage.setItem('mys_platform', 'taptap');
  setMockPreset('default-ready');
  const response = await apiClient.getDashboard();
  vi.spyOn(apiClient, 'getDashboard').mockResolvedValue({ ...response, data: { ...response.data, tapNeedsAttention: true } });
  const runs = await apiClient.listRuns({ limit: 1 });
  window.history.replaceState({}, '', '/runs?runId=' + runs.data.items[0].id);
  render(<App />);
  expect(await screen.findByLabelText('按账号筛选执行记录')).toBeVisible();
  expect(await screen.findByRole('img', { name: '有待处理的签到' })).toBeVisible();
  expect(screen.getByRole('button', { name: /TapTap/ })).toHaveAttribute('aria-pressed', 'false');
});
