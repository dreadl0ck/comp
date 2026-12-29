import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  policyFindUnique: vi.fn(),
  policyUpdate: vi.fn(),
  versionFindUnique: vi.fn(),
  memberFindFirst: vi.fn(),
}));

vi.mock('@/app/lib/auth', () => ({
  auth: { api: { getSession: async () => ({ user: { id: 'usr_1' } }) } },
}));
vi.mock('@db/server', () => ({
  db: {
    policy: { findUnique: mocks.policyFindUnique, update: mocks.policyUpdate },
    policyVersion: { findUnique: mocks.versionFindUnique },
    member: { findFirst: mocks.memberFindFirst },
  },
}));
vi.mock('@/utils/s3', () => ({
  BUCKET_NAME: 'b',
  s3Client: {},
  getSignedUrl: async (_client: unknown, command: { input: { Key: string } }) =>
    `signed:${command.input.Key}`,
}));

import { POST as acceptPolicies } from './accept-policies/route';
import { POST as markCompleted } from './mark-policy-completed/route';
import { GET as policyPdfUrl } from './policy-pdf-url/route';

type Where = { id: string; organizationId?: string; policyId?: string; status?: string };

const policies = [
  { id: 'pol_a', organizationId: 'org_a', status: 'published', signedBy: [], pdfUrl: 'a.pdf' },
  { id: 'pol_b', organizationId: 'org_b', status: 'published', signedBy: [], pdfUrl: 'b.pdf' },
];
const versions = [
  { id: 'ver_a', policyId: 'pol_a', pdfUrl: 'a1.pdf' },
  { id: 'ver_b', policyId: 'pol_b', pdfUrl: 'b1.pdf' },
];
const find = <T extends object>(rows: T[], where: Where) =>
  rows.find((row) =>
    Object.entries(where).every(([key, value]) => row[key as keyof T] === value),
  ) ?? null;

const post = (body: unknown) =>
  new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) });

/** The signed-in user is a member of org_a only. */
describe('portal policy routes across organizations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.policyFindUnique.mockImplementation(async ({ where }: { where: Where }) =>
      find(policies, where),
    );
    mocks.versionFindUnique.mockImplementation(async ({ where }: { where: Where }) =>
      find(versions, where),
    );
    mocks.memberFindFirst.mockImplementation(
      async ({ where }: { where: { organizationId?: string } }) =>
        (where.organizationId ?? 'org_a') === 'org_a'
          ? { id: 'mem_a', organizationId: 'org_a' }
          : null,
    );
  });

  it('signs only policies of the own organization', async () => {
    await acceptPolicies(post({ policyIds: ['pol_a', 'pol_b'], memberId: 'mem_a' }));
    expect(mocks.policyUpdate.mock.calls.map(([args]) => args.where.id)).toEqual(['pol_a']);

    mocks.policyUpdate.mockClear();
    expect((await markCompleted(post({ policyId: 'pol_b' }))).status).toBe(404);
    expect(mocks.policyUpdate).not.toHaveBeenCalled();
    expect((await markCompleted(post({ policyId: 'pol_a' }))).status).toBe(200);
  });

  it('serves a version only for its own policy', async () => {
    const url = async (versionId: string) => {
      const query = `policyId=pol_a&versionId=${versionId}`;
      const response = await policyPdfUrl(new NextRequest(`http://localhost/x?${query}`));
      return (await response.json()).url;
    };
    expect(await url('ver_b')).toBeUndefined();
    expect(await url('ver_a')).toBe('signed:a1.pdf');
  });
});
