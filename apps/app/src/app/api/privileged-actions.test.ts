import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  memberRole: { value: 'employee' },
  retrieve: vi.fn(),
  createToken: vi.fn(),
  contextCreateMany: vi.fn(),
  decrypt: vi.fn(),
}));

vi.mock('@/utils/auth', () => ({
  auth: { api: { getSession: mocks.session, setActiveOrganization: vi.fn() } },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: vi.fn() }));
vi.mock('@trigger.dev/sdk', () => ({
  auth: { createTriggerPublicToken: mocks.createToken },
  runs: { retrieve: mocks.retrieve },
  tasks: { trigger: vi.fn() },
}));
vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: async () => ({ id: 'mem_1', role: mocks.memberRole.value }) },
    organizationRole: { findMany: async () => [] },
    context: { createMany: mocks.contextCreateMany },
  },
}));
vi.mock('@/lib/encryption', () => ({ decrypt: mocks.decrypt }));
// The action client is reduced to its handler, so tests pass ctx directly.
vi.mock('@/actions/safe-action', () => {
  const client = {
    metadata: () => client,
    inputSchema: () => client,
    action: (handler: unknown) => handler,
  };
  return { authActionClientWithoutOrg: client };
});
vi.mock('@/actions/organization/lib/initialize-organization', () => ({
  initializeOrganization: vi.fn(),
}));
vi.mock('@/actions/organization/lib/resolve-framework-ids', () => ({
  resolveFrameworkIds: vi.fn(),
}));
vi.mock('@/app/(app)/setup/lib/constants', () => ({ steps: [] }));

import { decryptCredential } from '@/actions/decrypt-credential';
import { completeOnboarding } from '@/app/(app)/onboarding/actions/complete-onboarding';
import { POST as triggerToken } from './questionnaire/trigger-token/route';
import { GET as runStatus } from './tasks/[taskId]/status/route';

describe('actions that need more than a login', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.memberRole.value = 'employee';
    mocks.session.mockResolvedValue({
      user: { id: 'usr_1', role: 'user' },
      session: { activeOrganizationId: 'org_1' },
    });
    mocks.createToken.mockResolvedValue('token');
    mocks.decrypt.mockResolvedValue('clear');
  });

  it('gives a job token only to members who may update questionnaires', async () => {
    const request = () =>
      triggerToken(
        new NextRequest('http://localhost/x', {
          method: 'POST',
          body: JSON.stringify({ taskId: 'answer-question' }),
        }),
      );

    expect((await request()).status).toBe(403);
    expect(mocks.createToken).not.toHaveBeenCalled();

    mocks.memberRole.value = 'admin';
    expect((await request()).status).toBe(200);
  });

  it('shows a run only to the organization it is for', async () => {
    const status = async (payload: unknown) => {
      mocks.retrieve.mockResolvedValue({ status: 'COMPLETED', output: 'secret', payload });
      const response = await runStatus(new NextRequest('http://localhost/x'), {
        params: Promise.resolve({ taskId: 'run_1' }),
      });
      return response.status;
    };

    expect(await status({ organizationId: 'org_2' })).toBe(404);
    expect(await status(undefined)).toBe(404);
    expect(await status({ organizationId: 'org_1' })).toBe(200);
  });

  it('decrypts credentials for platform admins only', async () => {
    const encrypted = { encrypted: '', iv: '', tag: '', salt: '' };
    await expect(decryptCredential(encrypted)).rejects.toThrow('Unauthorized');
    expect(mocks.decrypt).not.toHaveBeenCalled();

    mocks.session.mockResolvedValue({ user: { id: 'usr_1', role: 'admin' }, session: {} });
    await expect(decryptCredential(encrypted)).resolves.toBe('clear');
  });

  it('does not let an employee run the onboarding again', async () => {
    const complete = completeOnboarding as unknown as (args: unknown) => Promise<unknown>;
    await expect(
      complete({ parsedInput: { organizationId: 'org_1' }, ctx: { user: { id: 'usr_1' } } }),
    ).resolves.toEqual({ success: false, error: 'Access denied' });
    expect(mocks.contextCreateMany).not.toHaveBeenCalled();
  });
});
