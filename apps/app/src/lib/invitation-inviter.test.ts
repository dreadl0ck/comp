import { beforeEach, describe, expect, it, vi } from 'vitest';

const findRoles = vi.fn();
vi.mock('server-only', () => ({}));
vi.mock('@db/server', () => ({
  db: { organizationRole: { findMany: (...args: unknown[]) => findRoles(...args) } },
}));

import { getAssignableRoles } from './invitation-inviter';

const roles = (memberRole: string) =>
  getAssignableRoles({ organizationId: 'org_1', memberRole }).then((list) => list.sort());

describe('getAssignableRoles', () => {
  beforeEach(() => {
    findRoles.mockResolvedValue([
      { name: 'hr', permissions: JSON.stringify({ member: ['create', 'read'], app: ['read'] }) },
      { name: 'reader', permissions: JSON.stringify({ app: ['read'] }) },
      { name: 'lead', permissions: JSON.stringify({ control: ['update'] }) },
    ]);
  });

  it.each([
    ['owner', ['admin', 'auditor', 'contractor', 'employee', 'hr', 'lead', 'reader']],
    ['admin', ['admin', 'auditor', 'contractor', 'employee', 'hr', 'lead', 'reader']],
    ['auditor', ['auditor']],
    ['hr', ['contractor', 'employee', 'hr', 'reader']],
    ['employee', []],
  ])('%s may give %j', async (memberRole, expected) => {
    expect(await roles(memberRole)).toEqual(expected);
  });

  it('reads the custom roles of this organization only', async () => {
    await roles('admin');
    expect(findRoles).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: 'org_1' } }),
    );
  });
});
