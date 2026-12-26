import { it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { MallPanel, MallGood, MallOrder } from '../types/openapi';
import { apiClient } from '../api/client';
import { MallPage } from '../pages/MallPage';

const mount = () => render(<MemoryRouter initialEntries={['/accounts/a/mall']}><Routes>
  <Route path="/accounts/:accountId/mall" element={<MallPage />} /></Routes></MemoryRouter>);

function fixture() {
  const now = new Date(Date.now()).toISOString();
  const good: MallGood = { id: 'g', game: '原神', name: '测试道具', kind: 'role', price: 100,
    at: new Date(Date.now() + 3600000).toISOString(), end: new Date(Date.now() + 86400000).toISOString(),
    stock: 0, nextStock: 10, nextAt: new Date(Date.now() + 3600000).toISOString(), unlimited: false, image: null };
  const panel: MallPanel = { serverTime: now, fetchedAt: now, account: '示例账号', enabled: true,
    paused: false, goods: [good, { ...good, game: '绝区零', id: 'b', name: '其他商品' }], orders: [], balance: 500 };
  vi.spyOn(apiClient, 'getMall').mockImplementation(async () => ({ data: { ...panel }, requestId: 'test' }));
  return { panel, good, now };
}

it('按游戏筛选，明确选择角色后预约，能在我的预约取消', async () => {
  const user = userEvent.setup();
  const { panel, good, now } = fixture();
  const target = { id: 'r', label: '测试角色' };
  const order: MallOrder = { id: 'o', accountId: 'a', good, state: 'waiting', message: '等待开抢', repeat: true,
    createdAt: now, updatedAt: now, target };
  vi.spyOn(apiClient, 'previewMall').mockResolvedValue({ data: { good, balance: 500, targets: [target, { id: 'r2', label: '第二角色' }], quote: 'q' }, requestId: 'test' });
  const reserve = vi.spyOn(apiClient, 'reserveMall').mockImplementation(async () => {
    panel.orders = [order]; return { data: order, requestId: 'test' };
  });
  const cancel = vi.spyOn(apiClient, 'cancelMall').mockImplementation(async () => {
    panel.orders = [{ ...order, state: 'canceled', message: '已取消' }]; return { data: panel.orders[0], requestId: 'test' };
  });
  mount();
  await user.click(await screen.findByRole('button', { name: '原神' }));
  expect(screen.queryByText('其他商品')).toBeNull();
  await user.click(screen.getByRole('button', { name: '预约抢货' }));
  const confirm = await screen.findByRole('button', { name: /确认预约/ });
  expect(confirm).toBeDisabled();
  await user.selectOptions(screen.getByRole('combobox'), 'r');
  await user.click(screen.getByRole('checkbox'));
  await user.click(confirm);
  expect(reserve).toHaveBeenCalledWith('a', { goodsId: 'g', targetId: 'r', quote: 'q', repeat: true });
  await user.click(await screen.findByRole('button', { name: '取消预约' }));
  expect(cancel).toHaveBeenCalledWith('a', 'o');
  await waitFor(() => expect(screen.getByText('已取消')).toBeVisible());
});

it('自动兑换关闭时仍同步公开商品并显示分类和场次，隐藏消费按钮', async () => {
  const { panel, good } = fixture();
  const live = { ...panel, enabled: false, goods: [good, { ...good, id: 'b', name: '售罄商品', game: '崩坏3', at: null, stock: 0 }] };
  panel.enabled = false; panel.goods = []; panel.fetchedAt = null;
  const refresh = vi.spyOn(apiClient, 'refreshMall').mockResolvedValue({ data: live, requestId: 'test' });
  mount();
  expect(await screen.findByText('测试道具')).toBeVisible();
  expect(refresh).toHaveBeenCalledWith('a');
  expect(screen.getByText('原神 · 下批 10 份')).toBeVisible();
  expect(screen.getByText('崩坏3 · 已售罄')).toBeVisible();
  expect(screen.getByRole('button', { name: '崩坏3' })).toBeVisible();
  expect(screen.queryByText('预约抢货')).toBeNull();
  expect(screen.queryByText('立即兑换')).toBeNull();
});

it('有现货和未来补货时显示真实余量，二次确认前不提交', async () => {
  const { panel, good } = fixture();
  const user = userEvent.setup();
  const stocked = { ...good, at: null, stock: 618, nextStock: 1000 };
  panel.goods = [stocked];
  const reserve = vi.spyOn(apiClient, 'reserveMall');
  vi.spyOn(apiClient, 'previewMall').mockResolvedValue({ data: { good: stocked, balance: 500,
    targets: [{ id: 'role', label: '示例角色' }], quote: 'one' }, requestId: '1' });
  mount();
  expect(await screen.findByText('原神 · 现货 618 份')).toBeVisible();
  expect(screen.getByText(/下次补货/)).toBeVisible();
  expect(screen.queryByText('预约抢货')).toBeNull();
  await user.click(screen.getByRole('button', { name: '立即兑换' }));
  expect(await screen.findByText(/现货 618 份 · 确认后立即尝试兑换/)).toBeVisible();
  expect(screen.getByRole('button', { name: /确认兑换/ })).toBeEnabled();
  expect(reserve).not.toHaveBeenCalled();
});

it('实物无地址时能在预约里添加并刷新，刷新后仍需用户确认消费', async () => {
  const user = userEvent.setup();
  const { panel, good } = fixture();
  const item = { ...good, kind: 'address' as const, name: '测试徽章' };
  panel.goods = [item];
  const empty = { good: item, balance: 500, targets: [], quote: 'old' };
  const preview = vi.spyOn(apiClient, 'previewMall')
    .mockResolvedValueOnce({ data: empty, requestId: '1' })
    .mockResolvedValueOnce({ data: empty, requestId: '2' })
    .mockResolvedValueOnce({ data: { ...empty, targets: [{id: 'opaque', label: '张** · 示例市 · 尾号 1234'}], quote: 'new' }, requestId: '3' });
  const reserve = vi.spyOn(apiClient, 'reserveMall');
  mount();
  await user.click(await screen.findByRole('button', { name: '添加收货地址' }));
  expect(screen.getByTitle('米哈游通行证')).toHaveAttribute('src', 'https://user.mihoyo.com/address-management-m.html');
  await user.click(screen.getByRole('button', { name: '登录米哈游通行证' }));
  expect(screen.getByTitle('米哈游通行证')).toHaveAttribute('src', 'https://user.mihoyo.com/#/login');
  await user.click(screen.getByRole('button', { name: '返回地址管理' }));
  await user.click(screen.getByRole('button', { name: '完成' }));
  expect(preview).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '预约抢货' }));
  const box = within(await screen.findByRole('dialog', { name: '确认兑换' }));
  expect(box.getByRole('button', { name: /确认预约/ })).toBeDisabled();
  await user.click(box.getByRole('button', { name: '添加收货地址' }));
  await user.click(screen.getByRole('button', { name: '已保存，刷新地址' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('还没有查到收货地址');
  await user.click(screen.getByRole('button', { name: '已保存，刷新地址' }));
  expect(await box.findByRole('combobox')).toHaveValue('opaque');
  expect(box.getByRole('button', { name: /确认预约/ })).toBeEnabled();
  expect(reserve).not.toHaveBeenCalled();
  expect(preview).toHaveBeenCalledTimes(3);
});
