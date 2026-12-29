import { ForbiddenException } from '@nestjs/common';
import { db } from '@db';
import {
  BUILT_IN_ROLE_PERMISSIONS,
  parseRolePermissions,
  roleAssignmentError,
  type RolePermissions,
} from '@trycompai/auth';

const OWNER_ROLE = 'owner';

/**
 * Parse a comma-separated role string into a clean list of role names.
 */
export function parseRoles(role: string | null | undefined): string[] {
  return (role ?? '')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);
}

interface AuthorizeRoleChangeParams {
  callerUserId: string;
  organizationId: string;
  targetMember: { id: string; userId: string; role: string };
  newRole: string;
}

/**
 * Centralized authorization for role changes via PATCH /v1/people/:id.
 *
 * Enforces:
 *  - Caller cannot change their OWN role (use /organization/transfer-ownership for owner moves).
 *  - The 'owner' role can only be granted/revoked via /organization/transfer-ownership.
 *  - A caller cannot assign a role they do not themselves possess.
 */
export async function authorizeRoleChange({
  callerUserId,
  organizationId,
  targetMember,
  newRole,
}: AuthorizeRoleChangeParams): Promise<void> {
  const callerMember = await db.member.findFirst({
    where: { userId: callerUserId, organizationId, deactivated: false },
    select: { id: true, role: true },
  });

  if (!callerMember) {
    throw new ForbiddenException(
      'Caller is not a member of this organization',
    );
  }

  const callerRoles = parseRoles(callerMember.role);
  const existingRoles = parseRoles(targetMember.role);
  const newRoles = parseRoles(newRole);

  if (targetMember.userId === callerUserId) {
    throw new ForbiddenException(
      'You cannot change your own role. Use /organization/transfer-ownership to change ownership.',
    );
  }

  const newHasOwner = newRoles.includes(OWNER_ROLE);
  const existingHasOwner = existingRoles.includes(OWNER_ROLE);

  if (newHasOwner !== existingHasOwner) {
    throw new ForbiddenException(
      'Owner role can only be assigned via /organization/transfer-ownership',
    );
  }

  if (callerRoles.includes(OWNER_ROLE)) {
    return;
  }

  const checkRoles = await createRoleCheck({
    organizationId,
    callerRole: callerMember.role,
  });
  if (existingRoles.length > 0 && checkRoles(existingRoles)) {
    throw new ForbiddenException('You cannot change the roles of this member');
  }

  for (const role of newRoles) {
    if (!callerRoles.includes(role)) {
      throw new ForbiddenException(
        `You cannot assign the role "${role}" because you do not hold it`,
      );
    }
  }
}

/** The credential assigning roles: a member's roles, or an API key's scopes. */
export interface RoleAssigner {
  /** Comma-separated member roles; empty for API keys. */
  callerRole: string;
  isApiKey?: boolean;
  apiKeyScopes?: string[];
}

/** Returns a check that says why the caller may not give someone these roles. */
export async function createRoleCheck({
  organizationId,
  callerRole,
  isApiKey,
  apiKeyScopes,
}: RoleAssigner & { organizationId: string }): Promise<
  (targetRoles: string[]) => string | null
> {
  const customRoles = await db.organizationRole.findMany({
    where: { organizationId },
    select: { name: true, permissions: true },
  });
  const rolePermissions: Record<string, RolePermissions> = {};
  for (const role of customRoles) {
    rolePermissions[role.name] = parseRolePermissions(role.permissions) ?? {};
  }
  Object.assign(rolePermissions, BUILT_IN_ROLE_PERMISSIONS);

  const assignerRoles = isApiKey ? [] : parseRoles(callerRole);
  const assignerPermissions = isApiKey
    ? groupScopes(apiKeyScopes ?? [])
    : mergePermissions(
        assignerRoles
          .filter((role) => Object.hasOwn(rolePermissions, role))
          .map((role) => rolePermissions[role]),
      );

  return (targetRoles) =>
    roleAssignmentError({
      targetRoles,
      assignerRoles,
      assignerPermissions,
      rolePermissions,
    });
}

/**
 * For changes that hand over or restore a member's rights: a new login email,
 * reactivation. Owners and platform admins need a signed-in owner; anyone else
 * needs a caller who could assign the roles the member has.
 */
export async function authorizeMemberControl({
  organizationId,
  caller,
  targetMember,
}: {
  organizationId: string;
  caller: RoleAssigner;
  targetMember: { userId: string; role: string };
}): Promise<void> {
  const callerIsOwner =
    !caller.isApiKey && parseRoles(caller.callerRole).includes(OWNER_ROLE);
  if (callerIsOwner) return;

  const roles = parseRoles(targetMember.role);
  const user = await db.user.findUnique({
    where: { id: targetMember.userId },
    select: { role: true },
  });
  if (roles.includes(OWNER_ROLE) || user?.role === 'admin') {
    throw new ForbiddenException(
      'Only an organization owner can do this for an owner or platform admin',
    );
  }

  const checkRoles = await createRoleCheck({ organizationId, ...caller });
  if (checkRoles(roles)) {
    throw new ForbiddenException(
      'You cannot do this for a member with these roles',
    );
  }
}

function groupScopes(scopes: string[]): RolePermissions {
  return mergePermissions(
    scopes.map((scope) => {
      const [resource, action] = scope.split(':');
      return { [resource]: [action] };
    }),
  );
}

function mergePermissions(sets: RolePermissions[]): RolePermissions {
  const merged: RolePermissions = {};
  for (const permissions of sets) {
    for (const [resource, actions] of Object.entries(permissions)) {
      if (!Array.isArray(actions)) continue;
      merged[resource] = [...(merged[resource] ?? []), ...actions];
    }
  }
  return merged;
}
