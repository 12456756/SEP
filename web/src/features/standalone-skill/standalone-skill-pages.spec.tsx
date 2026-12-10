import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, downloadFile } from '@/lib/api-client';
import { StandaloneSkillDetailPage } from './standalone-skill-detail-page';
import { StandaloneSkillListPage } from './standalone-skill-list-page';

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  downloadFile: vi.fn(),
}));

const item = {
  id: 'skill-1', enterpriseId: 'ent-1', enterpriseName: '示例企业', ownerId: 'user-1', ownerName: '小李',
  name: '表格整理', description: '整理销售表格', status: 'SAVED_NOT_SUBMITTED' as const,
  currentRevision: 2, createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T01:00:00.000Z',
  submittedRevision: null, submittedById: null, submittedByName: null, submittedAt: null,
  adoptedRevision: null, adoptedById: null, adoptedByName: null, adoptedAt: null,
  revisions: [{ id: 'revision-2', revision: 2, packageSha256: 'b'.repeat(64), packageFilename: 'skill.zip',
    packageBytes: 2048, packageFileCount: 3, content: '# 表格整理\n\n整理销售数据。', createdAt: '2026-12-10T01:00:00.000Z' }],
};

function renderWithQuery(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('独立 Skill 管理页面', () => {
  beforeEach(() => vi.clearAllMocks());

  it('平台管理员列表显示企业归属和待提交状态', async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [item], total: 1, page: 1, limit: 20 });
    renderWithQuery(<StandaloneSkillListPage scope="admin" />);

    expect((await screen.findAllByText('表格整理')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('示例企业').length).toBeGreaterThan(0);
    expect(screen.getAllByText('待提交').length).toBeGreaterThan(0);
    expect(api.get).toHaveBeenCalledWith('/admin/standalone-skills?page=1&limit=20');
  });

  it('详情展示当前 SKILL.md、修订记录并按版本下载', async () => {
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path === '/enterprise/standalone-skills/skill-1') return item;
      if (path === '/enterprise/standalone-skills/skill-1/revisions?page=1&limit=10') {
        return { items: [{ ...item.revisions[0], content: undefined }], total: 2, page: 1, limit: 10 };
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.mocked(downloadFile).mockResolvedValue({ filename: 'skill.zip', sha256: 'b'.repeat(64) });
    renderWithQuery(<StandaloneSkillDetailPage scope="enterprise" id="skill-1" />);

    expect((await screen.findAllByRole('heading', { level: 1, name: '表格整理' })).length).toBeGreaterThan(0);
    expect(screen.getByText('整理销售数据。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '采纳到企业' })).not.toBeInTheDocument();
    expect(await screen.findByText('共 2 个版本')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: '下载此版本' })[0]);
    await waitFor(() => expect(downloadFile).toHaveBeenCalledWith('/enterprise/standalone-skills/skill-1/revisions/2/artifact'));
  });

  it('已提交的 Skill 仍显示在管理员列表中，并支持状态筛选', async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [{ ...item, status: 'SUBMITTED' }], total: 1, page: 1, limit: 20 });
    renderWithQuery(<StandaloneSkillListPage scope="enterprise" />);
    expect((await screen.findAllByText('表格整理')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('已提交').length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Skill 状态'), { target: { value: 'SUBMITTED' } });
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/enterprise/standalone-skills?page=1&limit=20&status=SUBMITTED'));
  });

  it('管理员详情展示提交人、版本、时间和使用范围，不提供代提交按钮', async () => {
    const submitted = { ...item, status: 'SUBMITTED', submittedRevision: 2,
      submittedById: item.ownerId, submittedByName: '提交者小李', submittedAt: '2026-12-10T02:00:00.000Z' };
    vi.mocked(api.get).mockImplementation(async (path) => path.includes('/revisions?')
      ? { items: submitted.revisions, total: 1, page: 1, limit: 10 } : submitted);
    renderWithQuery(<StandaloneSkillDetailPage scope="admin" id="skill-1" />);
    expect(await screen.findByText('提交者小李')).toBeInTheDocument();
    expect(screen.getByText('仅提交人')).toBeInTheDocument();
    expect(screen.getByText('提交时间')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /提交/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '采纳到企业' })).not.toBeInTheDocument();
  });

  it('企业管理员确认采纳后，展示企业使用范围和原贡献者', async () => {
    const submitted = { ...item, status: 'SUBMITTED', submittedRevision: 2, submittedByName: '小李', submittedAt: item.updatedAt };
    vi.mocked(api.get).mockImplementation(async (path) => path.includes('/revisions?')
      ? { items: submitted.revisions, total: 1, page: 1, limit: 10 } : submitted);
    vi.mocked(api.post).mockResolvedValue({ ...submitted, adoptedRevision: 2,
      adoptedById: 'admin-1', adoptedByName: '企业管理员小王', adoptedAt: item.updatedAt, replayed: false });
    renderWithQuery(<StandaloneSkillDetailPage scope="enterprise" id="skill-1" />);
    fireEvent.click(await screen.findByRole('button', { name: '采纳到企业' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('贡献者仍为原提交人');
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认采纳' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/enterprise/standalone-skills/skill-1/adopt', { expectedRevision: 2 }));
    expect(await screen.findByText('企业管理员小王')).toBeInTheDocument();
    expect(screen.getByText('本企业成员')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '采纳到企业' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('采纳失败在确认框中显示后端具体原因，保留重试入口', async () => {
    const submitted = { ...item, status: 'SUBMITTED', submittedRevision: 2, submittedAt: item.updatedAt };
    vi.mocked(api.get).mockImplementation(async (path) => path.includes('/revisions?')
      ? { items: [], total: 0, page: 1, limit: 10 } : submitted);
    vi.mocked(api.post).mockRejectedValue(new Error('Skill 提交版本已变化，请刷新后再采纳'));
    renderWithQuery(<StandaloneSkillDetailPage scope="enterprise" id="skill-1" />);
    fireEvent.click(await screen.findByRole('button', { name: '采纳到企业' }));
    fireEvent.click(screen.getByRole('button', { name: '确认采纳' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Skill 提交版本已变化，请刷新后再采纳');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认采纳' })).toBeEnabled();
  });

  it('采纳进行中阻止重复确认和关闭', async () => {
    const submitted = { ...item, status: 'SUBMITTED', submittedRevision: 2, submittedAt: item.updatedAt };
    vi.mocked(api.get).mockImplementation(async (path) => path.includes('/revisions?')
      ? { items: [], total: 0, page: 1, limit: 10 } : submitted);
    let finish!: (value: unknown) => void;
    vi.mocked(api.post).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    renderWithQuery(<StandaloneSkillDetailPage scope="enterprise" id="skill-1" />);
    fireEvent.click(await screen.findByRole('button', { name: '采纳到企业' }));
    fireEvent.click(screen.getByRole('button', { name: '确认采纳' }));
    expect(await screen.findByRole('button', { name: '正在采纳...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();
    expect(api.post).toHaveBeenCalledTimes(1);
    finish({ ...submitted, adoptedRevision: 2, adoptedAt: item.updatedAt });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('管理员列表支持采纳筛选并展示采纳状态', async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [{ ...item, status: 'SUBMITTED', adoptedRevision: 2, adoptedAt: item.updatedAt }], total: 1, page: 1, limit: 20 });
    renderWithQuery(<StandaloneSkillListPage scope="admin" />);
    await screen.findAllByText('表格整理');
    expect(screen.getAllByText('已采纳').length).toBeGreaterThan(1);
    fireEvent.change(screen.getByLabelText('Skill 采纳情况'), { target: { value: 'ADOPTED' } });
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/admin/standalone-skills?page=1&limit=20&adoption=ADOPTED'));
  });
});
