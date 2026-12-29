/** `resource -> actions` for a role, or for the scopes of an API key. */
type Permissions = Record<string, readonly string[]>;

export interface RoleAssignmentParams {
  targetRoles: string[];
  /** Member roles of the assigner; empty for an API key. */
  assignerRoles: string[];
  /** What the assigner may do in this organization. */
  assignerPermissions: Permissions;
  /** Built-in and custom roles of this organization, by name. */
  rolePermissions: Record<string, Permissions>;
}

// Never available as API key scopes, so a full-access key cannot hold them.
const SESSION_ONLY_RESOURCES = ['invitation', 'team'];

const lookup = (roles: Record<string, Permissions>, name: string) =>
  Object.hasOwn(roles, name) ? roles[name] : undefined;

function covers(held: Permissions, wanted: Permissions): boolean {
  return Object.entries(wanted).every(
    ([resource, actions]) =>
      SESSION_ONLY_RESOURCES.includes(resource) ||
      actions.every((action) => held[resource]?.includes(action)),
  );
}

/**
 * Why the assigner may not give someone these roles, or null when it may.
 *
 * - `owner` only moves through an ownership transfer.
 * - Owners, admins and credentials holding every admin permission give any other
 *   role, but no role with a right to delete the organization they lack themselves.
 * - An auditor gives only `auditor`.
 * - Others with a member permission give employee, contractor and roles whose
 *   permissions they hold themselves.
 */
export function roleAssignmentError({
  targetRoles,
  assignerRoles,
  assignerPermissions,
  rolePermissions,
}: RoleAssignmentParams): string | null {
  if (targetRoles.length === 0) return 'A role is required.';
  if (targetRoles.includes('owner')) {
    return 'Owner role can only be assigned via /organization/transfer-ownership';
  }

  const managesMembers = (permissions?: Permissions) =>
    ['create', 'update'].some((action) => permissions?.member?.includes(action));
  const isAdmin =
    assignerRoles.some((role) => role === 'owner' || role === 'admin') ||
    covers(assignerPermissions, rolePermissions.admin ?? { member: ['*'] });
  const auditorOnly =
    assignerRoles.includes('auditor') &&
    !assignerRoles.some(
      (role) => role !== 'auditor' && managesMembers(lookup(rolePermissions, role)),
    );

  const refused = targetRoles.filter((role) => {
    const wanted = lookup(rolePermissions, role);
    if (isAdmin) {
      return (
        !!wanted?.organization?.includes('delete') &&
        !assignerPermissions.organization?.includes('delete')
      );
    }
    if (auditorOnly) return role !== 'auditor';
    if (!managesMembers(assignerPermissions)) return true;
    if (role === 'employee' || role === 'contractor') return false;
    return !wanted || !covers(assignerPermissions, wanted);
  });

  return refused.length > 0 ? `You cannot assign privileged roles: ${refused.join(', ')}.` : null;
}
