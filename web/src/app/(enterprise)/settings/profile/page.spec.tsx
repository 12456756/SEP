import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsPage from './page';

const mocks = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('@/features/auth/leave-enterprise-panel', () => ({ LeaveEnterprisePanel: () => null }));
vi.mock('@/features/auth/use-auth', () => ({
  useLogout: () => ({}), useRequestEmailVerification: () => ({}), useRequestEmailChange: () => ({}),
}));
vi.mock('@/features/user/use-user', () => ({
  useMe: () => ({ data: { id: 'user', name: 'Test User', email: 'test@example.com', avatar: null, emailVerifiedAt: '2026-01-01' } }),
  useUpdateProfile: () => ({}), useUploadAvatar: () => ({ mutateAsync: mocks.upload, isPending: false }),
}));

beforeEach(() => { vi.clearAllMocks(); mocks.upload.mockResolvedValue({ avatar: '/avatar.png' }); });

describe('avatar input size', () => {
  it('accepts a 16 MiB image and displays the shared limit', async () => {
    render(<SettingsPage />);
    expect(screen.getByText('支持 PNG、JPG、WebP，最大 16 MiB')).toBeInTheDocument();
    const file = new File([new Uint8Array(16 * 1024 * 1024)], 'avatar.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('选择头像图片'), { target: { files: [file] } });
    await screen.findByText('头像已更新');
    expect(mocks.upload).toHaveBeenCalledWith(file);
  });

  it('rejects an image one byte above 16 MiB before uploading', () => {
    render(<SettingsPage />);
    const file = new File([new Uint8Array(16 * 1024 * 1024 + 1)], 'avatar.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('选择头像图片'), { target: { files: [file] } });
    expect(screen.getByRole('alert')).toHaveTextContent('不能超过 16 MiB');
    expect(mocks.upload).not.toHaveBeenCalled();
  });
});
