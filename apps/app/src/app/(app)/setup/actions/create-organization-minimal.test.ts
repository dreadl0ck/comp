import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDb, mockServerApiGet } = vi.hoisted(() => ({
  mockDb: {
    member: { count: vi.fn(), findFirst: vi.fn() },
    organization: { findFirst: vi.fn(), create: vi.fn(), delete: vi.fn() },
    onboarding: { create: vi.fn() },
    frameworkEditorFramework: { findMany: vi.fn() },
  },
  mockServerApiGet: vi.fn(),
}));

// The action client is reduced to its handler, so tests pass input directly.
vi.mock('@/actions/safe-action', () => {
  const client = {
    metadata: () => client,
    inputSchema: () => client,
    action: (handler: unknown) => handler,
  };
  return { authActionClientWithoutOrg: client };
});
vi.mock('@db/server', () => ({ db: mockDb }));
vi.mock('@/env.mjs', () => ({ env: { NEXT_PUBLIC_SELF_HOSTED: 'true' } }));
vi.mock('@/lib/api-server', () => ({ serverApi: { get: mockServerApiGet } }));
vi.mock('@/lib/db/employee', () => ({ createTrainingVideoEntries: vi.fn() }));
vi.mock('@/actions/organization/lib/initialize-organization', () => ({
  initializeOrganization: vi.fn(),
}));
vi.mock('@/actions/organization/lib/grant-initial-pentest-credit', () => ({
  grantInitialPentestCredit: vi.fn(),
}));
vi.mock('@/utils/auth', async () => {
  const { mockAuth } = await import('@/test-utils/mocks/auth');
  return { auth: mockAuth };
});

import { createMockSession, createMockUser, mockAuthApi } from '@/test-utils/mocks/auth';
import { createOrganizationMinimal } from './create-organization-minimal';

const create = () => {
  const handler = createOrganizationMinimal as unknown as (args: unknown) => Promise<unknown>;
  return handler({
    parsedInput: {
      frameworkIds: ['frk_1'],
      organizationName: 'Example',
      website: 'https://example.com',
    },
    ctx: {},
  });
};

describe('createOrganizationMinimal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthApi.getSession.mockResolvedValue({
      session: createMockSession(),
      user: createMockUser(),
    });
    mockDb.member.count.mockResolvedValue(0);
    mockDb.member.findFirst.mockResolvedValue(null);
    mockDb.organization.findFirst.mockResolvedValue(null);
    mockDb.organization.create.mockResolvedValue({ id: 'org_1' });
    mockDb.frameworkEditorFramework.findMany.mockResolvedValue([]);
  });

  it('creates the organization when the API allows it', async () => {
    mockServerApiGet.mockResolvedValue({ data: { canCreateOrganization: true }, status: 200 });

    await expect(create()).resolves.toEqual({ success: true, organizationId: 'org_1' });
    expect(mockServerApiGet).toHaveBeenCalledWith('/v1/auth/me');
  });

  it.each([
    ['the API refuses', { data: { canCreateOrganization: false }, status: 200 }],
    ['the API cannot be reached', { error: 'Network error', status: 0 }],
  ])('creates nothing when %s', async (_case, response) => {
    mockServerApiGet.mockResolvedValue(response);

    await expect(create()).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('cannot create organizations'),
    });
    expect(mockDb.organization.create).not.toHaveBeenCalled();
  });
});
