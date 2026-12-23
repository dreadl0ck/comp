import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDb } = vi.hoisted(() => ({
  mockDb: {
    invitation: { findFirst: vi.fn(), update: vi.fn() },
    member: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
}));

// The action client is reduced to its handler, so tests pass ctx directly.
vi.mock('../safe-action', () => {
  const client = {
    metadata: () => client,
    inputSchema: () => client,
    action: (handler: unknown) => handler,
  };
  return { authActionClientWithoutOrg: client };
});
vi.mock('@db/server', () => ({ db: mockDb }));
vi.mock('@/lib/db/employee', () => ({ createTrainingVideoEntries: vi.fn() }));
vi.mock('@/utils/auth', async () => {
  const { mockAuth } = await import('@/test-utils/mocks/auth');
  return { auth: mockAuth };
});

import { createMockSession, createMockUser } from '@/test-utils/mocks/auth';
import { completeInvitation } from './accept-invitation';

const accept = (emailVerified: boolean) => {
  const handler = completeInvitation as unknown as (args: unknown) => Promise<unknown>;
  return handler({
    parsedInput: { inviteCode: 'inv_1' },
    ctx: { user: createMockUser({ emailVerified }), session: createMockSession() },
  });
};

describe('completeInvitation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDb.invitation.findFirst.mockResolvedValue({
      id: 'inv_1',
      role: 'admin',
      organizationId: 'org_1',
      organization: { id: 'org_1', name: 'Org' },
    });
    mockDb.member.findFirst.mockResolvedValue(null);
    mockDb.member.create.mockResolvedValue({ id: 'mem_1' });
  });

  it('adds a user with a verified email to the organization', async () => {
    await expect(accept(true)).resolves.toEqual({
      success: true,
      data: { accepted: true, organizationId: 'org_1' },
    });
    expect(mockDb.member.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ organizationId: 'org_1', role: 'admin' }),
    });
  });

  it('asks a user with an unverified email to verify it first', async () => {
    await expect(accept(false)).rejects.toThrow('Verify your email address');

    expect(mockDb.member.create).not.toHaveBeenCalled();
    expect(mockDb.member.update).not.toHaveBeenCalled();
    expect(mockDb.invitation.update).not.toHaveBeenCalled();
  });
});
