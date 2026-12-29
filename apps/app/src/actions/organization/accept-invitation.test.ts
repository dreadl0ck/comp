import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDb } = vi.hoisted(() => ({
  mockDb: {
    invitation: { findFirst: vi.fn(), update: vi.fn() },
    member: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
    organizationRole: { findMany: vi.fn() },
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

interface Members {
  inviter: { role: string } | null;
  invitee?: { id: string; role: string; deactivated: boolean; offboardDate: Date | null };
}

function setMembers({ inviter, invitee }: Members) {
  mockDb.member.findFirst.mockImplementation(async ({ where }: { where: { userId: string } }) =>
    where.userId === 'usr_inviter' ? inviter : (invitee ?? null),
  );
}

describe('completeInvitation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDb.invitation.findFirst.mockResolvedValue({
      id: 'inv_1',
      role: 'admin',
      organizationId: 'org_1',
      inviterId: 'usr_inviter',
      createdAt: new Date('2026-06-02'),
      organization: { id: 'org_1', name: 'Org' },
    });
    mockDb.user.findUnique.mockResolvedValue({ role: 'user' });
    mockDb.organizationRole.findMany.mockResolvedValue([]);
    setMembers({ inviter: { role: 'admin' } });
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

  it('only looks for unexpired invitations', async () => {
    await accept(true);

    expect(mockDb.invitation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ expiresAt: { gt: expect.any(Date) } }),
      }),
    );
  });

  it.each([
    ['an auditor', { role: 'auditor' }],
    ['someone who left', null],
  ])('refuses an admin invitation from %s', async (_who, inviter) => {
    setMembers({ inviter });

    await expect(accept(true)).rejects.toThrow('no longer valid');
    expect(mockDb.member.create).not.toHaveBeenCalled();
  });

  it('does not bring back a member with an invitation from before the offboarding', async () => {
    const invitee = {
      id: 'mem_1',
      role: 'employee',
      deactivated: true,
      offboardDate: new Date('2026-06-03'),
    };
    setMembers({ inviter: { role: 'admin' }, invitee });
    await expect(accept(true)).rejects.toThrow('expired');
    expect(mockDb.member.update).not.toHaveBeenCalled();

    setMembers({
      inviter: { role: 'admin' },
      invitee: { ...invitee, offboardDate: new Date('2026-06-01') },
    });
    await accept(true);
    expect(mockDb.member.update).toHaveBeenCalled();
  });
});
