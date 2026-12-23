import { permissionsGrant, resolveRolePermissions } from './app-access';
import { resolveServiceByName } from './service-token.config';
import type { AuthContext } from './types';

/**
 * The `resource:action` scopes out of `scopes` that the calling credential holds
 * itself. Same precedence as PermissionGuard.
 */
export async function filterHeldScopes({
  caller,
  scopes,
}: {
  caller: AuthContext;
  scopes: string[];
}): Promise<string[]> {
  if (caller.isApiKey) {
    return scopes.filter((scope) => caller.apiKeyScopes?.includes(scope));
  }
  if (caller.isServiceToken) {
    const service = resolveServiceByName(caller.serviceName);
    return scopes.filter((scope) => service?.permissions.includes(scope));
  }
  if (caller.isPlatformAdmin) return scopes;

  const permissions = await resolveRolePermissions(
    caller.organizationId,
    caller.userRoles ?? [],
  );
  return scopes.filter((scope) => {
    const [resource, action] = scope.split(':');
    return permissionsGrant(permissions, resource, action);
  });
}
