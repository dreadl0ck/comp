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

  const customRoles = await db.organizationRole.findMany({
    where: { organizationId },
    select: { name: true, permissions: true },
  });
  const rolePermissions: Record<string, RolePermissions> = {};
  for (const role of customRoles) {
    rolePermissions[role.name] = parseRolePermissions(role.permissions) ?? {};
  }
  Object.assign(rolePermissions, BUILT_IN_ROLE_PERMISSIONS);

  const assignerRoles = parseRolesString(member.role);
  const assignerPermissions: RolePermissions = {};
  for (const role of assignerRoles) {
    if (!Object.hasOwn(rolePermissions, role)) continue;
    for (const [resource, actions] of Object.entries(rolePermissions[role])) {
      assignerPermissions[resource] = [...(assignerPermissions[resource] ?? []), ...actions];
    }
  }

  return (
    roleAssignmentError({
      targetRoles: parseRolesString(invitation.role),
      assignerRoles,
      assignerPermissions,
      rolePermissions,
    }) === null
  );
}
