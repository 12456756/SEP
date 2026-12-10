import { expect, test } from '@playwright/test';

test.use({ channel: process.env.PLAYWRIGHT_CHANNEL, video: 'off' });

const samples = [
  { id: 'contract', title: '快速找出合同风险', category: '法务办公', description: '标出付款、违约和续约条款。' },
  { id: 'sales', title: '从销售表格生成周报', category: '销售运营', description: '找出波动最大的产品和地区。' },
  { id: 'research', title: '整理市场调研资料', category: '市场研究', description: '把零散资料整理成一份可核对的报告。' },
  { id: 'automation', title: '自动归档业务文件', category: '流程自动化', description: '按部门归类并整理文件清单。' },
].map(row => ({ ...row, sortOrder: 0, duration: 24, videoUrl: `/api/scene-cases/${row.id}/video/asset`,
  coverUrl: row.id === 'sales' ? '/assets/employees/silicon/perf-benchmark-full.webp' : '/assets/employees/silicon/perf-benchmark-face.webp' }));

test('public gallery opens from the homepage and requests media only on play', async ({ page }, info) => {
  let requested = 0;
  await page.route('**/api/scene-cases', route => route.fulfill({ json: samples }));
  await page.route('**/api/**/video/**', route => { requested++; return route.fulfill({ status: 404 }); });
  await page.route('**/api/auth/refresh', route => route.fulfill({ status: 401 }));
  await page.goto('/');
  await page.getByRole('link', { name: '场景案例', exact: true }).first().click();
  await expect(page).toHaveURL(/\/cases$/);
  await expect(page.getByRole('heading', { name: samples[0].title })).toBeVisible();
  const cards = page.locator('article');
  const first = (await cards.nth(0).boundingBox())!;
  const second = (await cards.nth(1).boundingBox())!;
  expect(second.y).toBe(first.y);
  expect(second.x).toBeGreaterThan(first.x);
  expect(requested).toBe(0);
  await page.screenshot({ path: info.outputPath('cases-desktop.png') });
  await page.getByRole('button', { name: `播放 ${samples[0].title}` }).click();
  await expect.poll(() => requested).toBeGreaterThan(0);
  await expect(page.getByText('视频暂时无法播放，请重试。')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.reload();
  await expect(cards).toHaveCount(4);
  expect((await cards.nth(1).boundingBox())!.y).toBeGreaterThan((await cards.nth(0).boundingBox())!.y);
  await page.screenshot({ path: info.outputPath('cases-mobile.png') });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const home = page.getByRole('link', { name: '返回首页' });
  await expect(home).toBeInViewport();
  await home.click();
  await expect(page).toHaveURL(/\/$/);
});

test('platform administrator can save a draft, publish it and take it offline', async ({ page }, info) => {
  const base = '/api/admin/scene-cases';
  const asset = { id: 'video-ready', kind: 'video', status: 'READY', bytes: 3, duration: 1, error: null };
  let row: Record<string, unknown> | null = null;
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (pathname === '/api/auth/refresh') return route.fulfill({ json: { token: 'scene-case-test', user: { id: 'admin', name: '平台管理员', role: 'ADMIN' }, enterprise: null, roleInEnterprise: null } });
    if (pathname === base && method === 'GET') return route.fulfill({ json: { cases: row ? [row] : [], categories: ['法务办公'], limits: { videoBytes: 209715200, coverBytes: 10485760 } } });
    if (pathname === `${base}/assets`) return route.fulfill({ status: 201, json: asset });
    if (pathname === base && method === 'POST') {
      row = { ...route.request().postDataJSON(), id: 'one', revision: 0, publishedAt: null, video: asset, cover: null };
      return route.fulfill({ status: 201, json: row });
    }
    if (pathname.endsWith('/publish') || pathname.endsWith('/unpublish')) {
      row = { ...row, revision: Number(row?.revision) + 1, publishedAt: pathname.endsWith('/publish') ? '2026-12-10T01:00:00Z' : null };
      return route.fulfill({ status: 204 });
    }
    if (pathname.endsWith('/unread-count')) return route.fulfill({ json: { count: 0 } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/admin/scene-cases');
  await page.getByRole('button', { name: '新增案例' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('标题').fill(samples[0].title);
  await form.getByLabel('类别').fill(samples[0].category);
  await form.getByLabel('简介').fill(samples[0].description);
  await form.getByLabel('视频 ≤').setInputFiles({ name: 'case.mp4', mimeType: 'video/mp4', buffer: Buffer.from('mp4') });
  await expect(form.getByRole('button', { name: '预览第一帧' })).toBeVisible();
  await info.attach('admin-dialog', { body: await page.screenshot(), contentType: 'image/png' });
  await form.getByRole('button', { name: '保存草稿' }).click();
  await expect(page.getByText('法务办公 · 排序 0 · 未发布')).toBeVisible();
  await page.getByRole('button', { name: '发布', exact: true }).click();
  await page.getByRole('dialog', { name: '发布案例' }).getByRole('button', { name: '发布', exact: true }).click();
  await expect(page.getByText('法务办公 · 排序 0 · 已发布')).toBeVisible();
  await page.getByRole('button', { name: '下架', exact: true }).click();
  await page.getByRole('dialog', { name: '下架案例' }).getByRole('button', { name: '下架', exact: true }).click();
  await expect(page.getByText('法务办公 · 排序 0 · 未发布')).toBeVisible();
});
