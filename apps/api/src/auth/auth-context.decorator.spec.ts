import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { AuthContext } from './auth-context.decorator';
import type { AuthenticatedRequest } from './types';

/** Runs the parameter decorator against a request, as Nest does for a handler. */
function resolveAuthContext(request: Partial<AuthenticatedRequest>) {
  class TestController {
    handler(@AuthContext() _context: unknown) {}
  }
  const args = Reflect.getMetadata(
    ROUTE_ARGS_METADATA,
    TestController,
    'handler',
  ) as Record<
    string,
    { factory: (data: unknown, context: ExecutionContext) => unknown }
  >;
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return Object.values(args)[0].factory(undefined, context);
}

describe('AuthContext', () => {
  it('includes the scopes of an API key', () => {
    expect(
      resolveAuthContext({
        organizationId: 'org_1',
        authType: 'api-key',
        isApiKey: true,
        isPlatformAdmin: false,
        userRoles: null,
        apiKeyScopes: ['member:create'],
      }),
    ).toEqual(
      expect.objectContaining({
        isApiKey: true,
        apiKeyScopes: ['member:create'],
      }),
    );
  });
});
