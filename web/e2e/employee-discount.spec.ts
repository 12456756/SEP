import { expect, test, type Page } from '@playwright/test';

test.use({ channel: process.env.PLAYWRIGHT_CHANNEL, video: 'off' });

const enterprise = { id: 'enterprise-demo', name: '示例企业' };
const discount = { percent: 80, startsAt: '2025-01-01T00:00:00.000Z', endsAt: '2099-12-31T00:00:00.000Z' };
const employee = {
  id: 'employee-demo', name: '示例写作助手', description: '协助撰写报告',
  industry: '通用', position: '写作', functionalCategory: 'OPERATIONS_ORG',
  avatar: null, annualPriceCNY: 1_000, price: null, includedComputeCNY: 0, version: '1.0.0',
  publishedAt: null, bindings: [], _count: { subscriptions: 0 },
};

async function mockApi(page: Page, viewer: 'guest' | 'member' | 'enterprise-admin' | 'platform', percent = 80) {
  let rule: typeof discount | null = null;
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/refresh') {
      if (viewer === 'guest') return route.fulfill({ status: 401, json: { message: '需要登录' } });
      return route.fulfill({ json: {
        token: 'test-token',
        user: { id: viewer, name: '测试账号', email: 'viewer@example.test', avatar: null, role: viewer === 'platform' ? 'ADMIN' : 'USER' },
        enterprise: viewer === 'platform' ? null : enterprise,
        roleInEnterprise: viewer === 'platform' ? null : viewer === 'member' ? 'MEMBER' : 'ENTERPRISE_ADMIN',
      } });
    }
    if (url.pathname === '/api/admin/enterprises') return route.fulfill({ json: {
      data: [{ ...enterprise, description: '', suspended: false, balance: 1000, memberCount: 2, subscriptionCount: 0, createdAt: discount.startsAt, employeeDiscount: rule }],
      total: 1, page: 1, pageSize: 20, totalPages: 1,
    } });
    if (url.pathname === '/api/admin/enterprises/enterprise-demo/employee-discount') {
      rule = route.request().postDataJSON().discount;
      return route.fulfill({ json: { discount: rule } });
    }
    if (url.pathname === '/api/market/enterprise/employees') return route.fulfill({ json: {
      enterpriseId: enterprise.id, discount: { ...discount, percent },
      employees: [{ ...employee, annualPriceCNY: employee.annualPriceCNY * percent / 100, originalAnnualPriceCNY: 1000, employeeDiscountPercent: percent }],
    } });
    if (url.pathname === '/api/market/employees') return route.fulfill({ json: [employee] });
    if (url.pathname === '/api/cart') return route.fulfill({ json: { items: [], totalAmount: 0, itemCount: 0 } });
    if (url.pathname.endsWith('/unread-count')) return route.fulfill({ json: { count: 0 } });
    return route.fulfill({ json: [] });
  });
}

for (const percent of [85, 0]) {
test(`platform admin can set, reopen and cancel a ${percent}% discount`, async ({ page }, testInfo) => {
  await mockApi(page, 'platform');
  await page.goto('/admin/enterprises');
  const row = page.getByRole('row').filter({ hasText: enterprise.name });
  await row.getByRole('button', { name: '设置折扣' }).click();
  const dialog = page.getByRole('dialog', { name: '设置员工折扣' });
  await expect(dialog.getByRole('combobox')).toHaveText('8 折');
  await dialog.getByRole('combobox').click();
  const label = percent === 0 ? '免费' : '8.5 折';
  await page.getByRole('option', { name: label, exact: true }).click();
  await dialog.getByLabel('生效时间（本地时间）').fill('2026-12-01T10:00');
  await dialog.getByLabel('到期时间（本地时间）').fill('2099-12-31T10:00');
  await dialog.screenshot({ path: testInfo.outputPath('discount-dialog.png') });
  const saved = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith('/employee-discount'));
  await dialog.getByRole('button', { name: '保存' }).click();
  expect((await saved).postDataJSON().discount.percent).toBe(percent);
  await expect(dialog).toHaveCount(0);
  await expect(row.getByText(`${label} ·`, { exact: false })).toBeVisible();
  await row.getByRole('button', { name: '设置折扣' }).click();
  await expect(dialog.getByRole('combobox')).toHaveText(label);
  await dialog.screenshot({ path: testInfo.outputPath('saved-discount-dialog.png') });
  await dialog.getByRole('button', { name: '取消折扣' }).click();
  await expect(row.getByText(`${label} ·`, { exact: false })).toHaveCount(0);
});
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`free enterprise market price at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await mockApi(page, 'enterprise-admin', 0);
    let creates = 0;
    let confirms = 0;
    let alipay = 0;
    await page.route('**/api/orders/direct', async route => {
      creates++;
      expect(route.request().postDataJSON()).toEqual({ employeeId: employee.id, periodMonths: 12, expectedAmountCNY: 0 });
      await route.fulfill({ json: { id: 'free-order', orderNo: 'FREE1', totalAmount: '0.00', items: [] } });
    });
    await page.route('**/api/payment/balance/pay', async route => {
      confirms++;
      expect(route.request().postDataJSON()).toEqual({ orderId: 'free-order' });
      await route.fulfill({ json: { id: 'free-order', totalAmount: '0.00', status: 'PAID' } });
    });
    await page.route('**/api/payment/alipay/create', async route => {
      alipay++;
      await route.fulfill({ status: 400, json: { message: 'Unexpected Alipay request' } });
    });
    await page.goto('/marketplace');
    await expect(page.getByText(employee.name, { exact: true }).first()).toBeVisible();
    await expect(page.getByText('免费', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('原价 ¥1,000')).toBeVisible();
    await expect(page.getByText('0 折', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('market-free.png') });
    await page.getByRole('button', { name: '订阅', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '确认雇佣' });
    await expect(dialog.getByText('免费', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '支付宝', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: '免费雇佣', exact: true }).click();
    await expect(page.getByRole('heading', { name: '雇佣成功！' })).toBeVisible();
    expect({ creates, confirms, alipay }).toEqual({ creates: 1, confirms: 1, alipay: 0 });
  });
}

for (const viewer of ['guest', 'member', 'enterprise-admin'] as const) {
  test(`market price for ${viewer}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewer === 'member' ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    await mockApi(page, viewer);
    await page.goto('/marketplace');
    await expect(page.getByText(employee.name, { exact: true }).first()).toBeVisible();
    if (viewer === 'guest') {
      await expect(page.getByText('原价 ¥1,000')).toHaveCount(0);
      await expect(page.getByText(/¥1,000/).first()).toBeVisible();
    } else {
      await expect(page.getByText(/¥800/).first()).toBeVisible();
      await expect(page.getByText('原价 ¥1,000')).toBeVisible();
    }
    await page.screenshot({ path: testInfo.outputPath(`market-${viewer}.png`) });
  });
}
