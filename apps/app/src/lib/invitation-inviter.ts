import 'server-only';

import { parseRolesString } from '@/lib/permissions';
import { db } from '@db/server';
import {
  BUILT_IN_ROLE_PERMISSIONS,
  parseRolePermissions,
  roleAssignmentError,
  type RolePermissions,
} from '@trycompai/auth';

interface PendingInvitation {
  organizationId: string;
  inviterId: string;
  role: string;
}

/**
 * Whether the inviter could still give the invited role today. The API applies the
 * same rule when an invitation is created (`auth/organization-policy.ts`).
 */
export async function isInviterEntitled(invitation: PendingInvitation): Promise<boolean> {
  const { organizationId, inviterId } = invitation;
  const inviter = await db.user.findUnique({
    where: { id: inviterId },
    select: { role: true },
  });
  if (inviter?.role === 'admin') return true;

  const member = await db.member.findFirst({
    where: { userId: inviterId, organizationId, deactivated: false },
    select: { role: true },
  });
  if (!member) return false;

  const { mayAssign } = await createRoleCheck({ organizationId, memberRole: member.role });
  return mayAssign(parseRolesString(invitation.role));
}

/** The built-in and custom roles a member may give to someone it invites. */
export async function getAssignableRoles(params: RoleCheckParams): Promise<string[]> {
  const { roles, mayAssign } = await createRoleCheck(params);
  return roles.filter((role) => mayAssign([role]));
}

interface RoleCheckParams {
  organizationId: string;
  /** Comma-separated roles of the member who assigns. */
  memberRole: string;
}

async function createRoleCheck({ organizationId, memberRole }: RoleCheckParams) {
  const customRoles = await db.organizationRole.findMany({
    where: { organizationId },
    select: { name: true, permissions: true },
  });
  const rolePermissions: Record<string, RolePermissions> = {};
  for (const role of customRoles) {
    rolePermissions[role.name] = parseRolePermissions(role.permissions) ?? {};
  }
  Object.assign(rolePermissions, BUILT_IN_ROLE_PERMISSIONS);

  const assignerRoles = parseRolesString(memberRole);
  const assignerPermissions: RolePermissions = {};
  for (const role of assignerRoles) {
    if (!Object.hasOwn(rolePermissions, role)) continue;
    for (const [resource, actions] of Object.entries(rolePermissions[role])) {
      assignerPermissions[resource] = [...(assignerPermissions[resource] ?? []), ...actions];
    }
  }

  const mayAssign = (targetRoles: string[]) =>
    roleAssignmentError({ targetRoles, assignerRoles, assignerPermissions, rolePermissions }) ===
    null;
  return { roles: Object.keys(rolePermissions), mayAssign };
}
