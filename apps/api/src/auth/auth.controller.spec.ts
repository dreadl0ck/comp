const mockUserFindUnique = jest.fn();
const mockMemberFindMany = jest.fn();
const mockMemberCount = jest.fn();
const mockInvitationFindFirst = jest.fn();
const mockInvitationDelete = jest.fn();

jest.mock('@db', () => ({
  db: {
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    member: {
      findMany: (...a: unknown[]) => mockMemberFindMany(...a),
      count: (...a: unknown[]) => mockMemberCount(...a),
    },
    invitation: {
      findFirst: (...a: unknown[]) => mockInvitationFindFirst(...a),
      delete: (...a: unknown[]) => mockInvitationDelete(...a),
    },
  },
}));

// Both guards import ./auth.server, which validates SECRET_KEY and pulls in
// better-auth/redis at module load. Stub them so importing the controller is
// hermetic — the test calls the method directly and never runs the guards.
jest.mock('./hybrid-auth.guard', () => ({ HybridAuthGuard: class {} }));
jest.mock('./permission.guard', () => ({
  PermissionGuard: class {},
  PERMISSIONS_KEY: 'permissions',
}));

import { AuthController } from './auth.controller';
import { NotFoundException } from '@nestjs/common';
import type { AuthContext } from './types';

const sessionContext = (): AuthContext => ({
  organizationId: 'org_1',
  authType: 'session',
  isApiKey: false,
  isPlatformAdmin: false,
  userRoles: null,
  userId: 'user_1',
  userEmail: 'user@example.com',
});

describe('AuthController.deleteInvitation', () => {
  const controller = new AuthController();

  beforeEach(() => {
    jest.clearAllMocks();
    mockInvitationFindFirst.mockResolvedValue(null);
  });

  it('requires member deletion permission on the active API route', () => {
    expect(
      Reflect.getMetadata(
        'permissions',
        AuthController.prototype.deleteInvitation,
      ),
    ).toEqual([{ resource: 'member', actions: ['delete'] }]);
  });

  it('does not delete an invitation absent from the organization pending-invitation query', async () => {
    await expect(
      controller.deleteInvitation('inv_1', 'org_1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(mockInvitationFindFirst).toHaveBeenCalledWith({
      where: { id: 'inv_1', organizationId: 'org_1', status: 'pending' },
    });
    expect(mockInvitationDelete).not.toHaveBeenCalled();
  });

  it('revokes the matching pending invitation', async () => {
    mockInvitationFindFirst.mockResolvedValue({ id: 'inv_1' });
    mockInvitationDelete.mockResolvedValue({ id: 'inv_1' });
    await expect(
      controller.deleteInvitation('inv_1', 'org_1'),
    ).resolves.toEqual({ success: true });
    expect(mockInvitationDelete).toHaveBeenCalledWith({
      where: { id: 'inv_1' },
    });
  });
});

describe('AuthController.getMe — hasInactiveMembership (CS-569)', () => {
  const controller = new AuthController();

  beforeEach(() => {
    jest.clearAllMocks();
    mockUserFindUnique.mockResolvedValue({
      id: 'user_1',
      email: 'user@example.com',
      name: 'User',
      image: null,
      role: 'user',
    });
    mockInvitationFindFirst.mockResolvedValue(null);
  });

  it('returns hasInactiveMembership: false for a genuinely new user (no memberships at all)', async () => {
    mockMemberFindMany.mockResolvedValue([]);
    mockMemberCount.mockResolvedValue(0);

    const res = await controller.getMe(sessionContext());

    expect(res.organizations).toEqual([]);
    expect(res.hasInactiveMembership).toBe(false);
  });

  it('returns hasInactiveMembership: true for an offboarded user (no active org, only deactivated memberships)', async () => {
    mockMemberFindMany.mockResolvedValue([]); // no ACTIVE memberships
    mockMemberCount.mockResolvedValue(1); // one deactivated/inactive membership

    const res = await controller.getMe(sessionContext());

    expect(res.organizations).toEqual([]);
    expect(res.hasInactiveMembership).toBe(true);
    // The count that distinguishes "offboarded" from "new" must match
    // memberships that are deactivated OR no longer active.
    expect(mockMemberCount).toHaveBeenCalledWith({
      where: {
        userId: 'user_1',
        OR: [{ deactivated: true }, { isActive: false }],
      },
    });
  });

  it('returns hasInactiveMembership: false for an active member', async () => {
    mockMemberFindMany.mockResolvedValue([
      {
        id: 'member_1',
        role: 'owner',
        organizationId: 'org_1',
        organization: {
          id: 'org_1',
          name: 'Org',
          logo: null,
          onboardingCompleted: true,
          hasAccess: true,
          createdAt: new Date(),
        },
      },
    ]);
    mockMemberCount.mockResolvedValue(0);

    const res = await controller.getMe(sessionContext());

    expect(res.organizations).toHaveLength(1);
    expect(res.hasInactiveMembership).toBe(false);
  });
});

describe('AuthController.getMe — invitations and organization creation', () => {
  const controller = new AuthController();
  const originalEnv = { ...process.env };

  const mockUser = (overrides: { email?: string; emailVerified: boolean }) =>
    mockUserFindUnique.mockResolvedValue({
      id: 'user_1',
      email: 'user@example.com',
      name: 'User',
      image: null,
      role: 'user',
      ...overrides,
    });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.SELF_HOSTED = 'true';
    process.env.AUTH_ALLOWED_EMAILS = 'owner@example.com';
    mockMemberFindMany.mockResolvedValue([]);
    mockMemberCount.mockResolvedValue(0);
    mockInvitationFindFirst.mockResolvedValue({ id: 'inv_1' });
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('returns the pending invitation to a verified address', async () => {
    mockUser({ emailVerified: true });

    const res = await controller.getMe(sessionContext());

    expect(res.pendingInvitation).toEqual({ id: 'inv_1' });
  });

  it('returns no pending invitation until the address is verified', async () => {
    mockUser({ emailVerified: false });

    const res = await controller.getMe(sessionContext());

    expect(res.pendingInvitation).toBeNull();
  });

  it('reports whether the user may create organizations', async () => {
    mockUser({ email: 'owner@example.com', emailVerified: true });
    expect(
      (await controller.getMe(sessionContext())).canCreateOrganization,
    ).toBe(true);

    mockUser({ email: 'member@example.com', emailVerified: true });
    expect(
      (await controller.getMe(sessionContext())).canCreateOrganization,
    ).toBe(false);
  });

  it('reports that everyone may create organizations when not self-hosted', async () => {
    delete process.env.SELF_HOSTED;
    mockUser({ email: 'member@example.com', emailVerified: true });

    expect(
      (await controller.getMe(sessionContext())).canCreateOrganization,
    ).toBe(true);
  });
});
