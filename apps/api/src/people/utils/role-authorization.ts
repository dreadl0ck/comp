import { ForbiddenException } from '@nestjs/common';
import { db } from '@db';
import {
  BUILT_IN_ROLE_PERMISSIONS,
  isRestrictedRole,
  parseRolePermissions,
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
    where: { userId: callerUserId, organizationId },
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

/** The `member` actions the caller holds. They decide which roles it may assign. */
export async function resolveCallerMemberActions({
  organizationId,
  callerRole,
  isApiKey,
  apiKeyScopes,
}: RoleAssigner & { organizationId: string }): Promise<Set<string>> {
  if (isApiKey) {
    return new Set(
      (apiKeyScopes ?? [])
        .map((scope) => scope.split(':'))
        .filter(([resource, action]) => resource === 'member' && action)
        .map(([, action]) => action),
    );
  }

  const actions = new Set<string>();
  const customRoleNames: string[] = [];

  for (const role of parseRoles(callerRole)) {
    const builtIn = BUILT_IN_ROLE_PERMISSIONS[role];
    for (const action of builtIn?.member ?? []) actions.add(action);
    if (!builtIn) customRoleNames.push(role);
  }

  if (customRoleNames.length > 0) {
    const customRoles = await db.organizationRole.findMany({
      where: { organizationId, name: { in: customRoleNames } },
      select: { permissions: true },
    });
    for (const role of customRoles) {
      const permissions = parseRolePermissions(role.permissions);
      for (const action of permissions?.member ?? []) actions.add(action);
    }
  }

  return actions;
}

/**
 * Write-level = all CRUD actions. Callers with Write can assign any role but owner.
 * Partial access (e.g. auditor with create+read) can only assign
 * restricted roles (employee/contractor) and custom roles.
 */
export function validateAssignableRoles({
  targetRoles,
  callerMemberActions,
}: {
  targetRoles: string[];
  callerMemberActions: Set<string>;
}): string | null {
  if (targetRoles.includes(OWNER_ROLE)) {
    return 'Owner role can only be assigned via /organization/transfer-ownership';
  }
  const hasWriteAccess = ['create', 'read', 'update', 'delete'].every((a) =>
    callerMemberActions.has(a),
  );
  if (hasWriteAccess) return null;

  const disallowed = targetRoles.filter(
    (r) => !isRestrictedRole(r) && Object.hasOwn(BUILT_IN_ROLE_PERMISSIONS, r),
  );
  if (disallowed.length > 0) {
    return `You cannot assign privileged roles: ${disallowed.join(', ')}.`;
  }
  return null;
}
