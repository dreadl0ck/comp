const mockApiKeyCreate = jest.fn();

jest.mock('@db', () => ({
  db: {
    apiKey: { create: (...a: unknown[]) => mockApiKeyCreate(...a) },
    organizationRole: { findMany: jest.fn().mockResolvedValue([]) },
  },
}));

jest.mock('@trycompai/auth', () => ({
  BUILT_IN_ROLE_PERMISSIONS: {
    owner: {
      organization: ['read', 'update', 'delete'],
      apiKey: ['create', 'read', 'delete'],
      finding: ['read', 'update'],
    },
    admin: {
      organization: ['read', 'update'],
      apiKey: ['create', 'read', 'delete'],
      finding: ['read', 'update'],
    },
  },
  statement: {
    organization: ['read', 'update', 'delete'],
    member: ['create', 'read', 'update', 'delete'],
    invitation: ['create', 'read', 'delete'],
    team: ['create', 'read', 'update', 'delete'],
    control: ['create', 'read', 'update', 'delete'],
    evidence: ['create', 'read', 'update', 'delete'],
    policy: ['create', 'read', 'update', 'delete'],
    risk: ['create', 'read', 'update', 'delete'],
    vendor: ['create', 'read', 'update', 'delete'],
    task: ['create', 'read', 'update', 'delete'],
    framework: ['create', 'read', 'update', 'delete'],
    audit: ['create', 'read', 'update'],
    finding: ['create', 'read', 'update', 'delete'],
    questionnaire: ['create', 'read', 'update', 'delete'],
    integration: ['create', 'read', 'update', 'delete'],
    apiKey: ['create', 'read', 'delete'],
    app: ['read'],
    trust: ['read', 'update'],
    pentest: ['create', 'read', 'delete'],
    training: ['read', 'update'],
  },
}));

import { ForbiddenException } from '@nestjs/common';
import { ApiKeyService } from './api-key.service';
import type { AuthContext } from './types';

const sessionCaller = (overrides: Partial<AuthContext> = {}): AuthContext => ({
  organizationId: 'org_1',
  authType: 'session',
  isApiKey: false,
  isPlatformAdmin: false,
  userId: 'usr_1',
  userRoles: ['admin'],
  ...overrides,
});

const apiKeyCaller = (apiKeyScopes?: string[]): AuthContext => ({
  organizationId: 'org_1',
  authType: 'api-key',
  isApiKey: true,
  isPlatformAdmin: false,
  userRoles: null,
  apiKeyScopes,
});

describe('ApiKeyService', () => {
  let service: ApiKeyService;

  beforeEach(() => {
    service = new ApiKeyService();
  });

  describe('getAvailableScopes', () => {
    let scopes: string[];

    beforeEach(() => {
      scopes = service.getAvailableScopes();
    });

    it('should not include any invitation:* scopes', () => {
      const matches = scopes.filter((s) => s.startsWith('invitation:'));
      expect(matches).toEqual([]);
    });

    it('should not include any team:* scopes', () => {
      const matches = scopes.filter((s) => s.startsWith('team:'));
      expect(matches).toEqual([]);
    });

    it('should not include any compliance:* scopes', () => {
      const matches = scopes.filter((s) => s.startsWith('compliance:'));
      expect(matches).toEqual([]);
    });

    it('should include expected public resources', () => {
      const expected = [
        'risk',
        'vendor',
        'task',
        'control',
        'policy',
        'evidence',
        'framework',
        'audit',
        'finding',
        'questionnaire',
        'integration',
        'apiKey',
        'pentest',
      ];
      for (const resource of expected) {
        const matching = scopes.filter((s) => s.startsWith(`${resource}:`));
        expect(matching.length).toBeGreaterThan(0);
      }
    });

    it('should return scopes in resource:action format', () => {
      for (const scope of scopes) {
        expect(scope).toMatch(/^[a-zA-Z]+:[a-zA-Z]+$/);
      }
    });

    it('should not return an empty array', () => {
      expect(scopes.length).toBeGreaterThan(0);
    });
  });

  describe('create', () => {
    const create = (caller: AuthContext, scopes: string[]) =>
      service.create({ organizationId: 'org_1', name: 'Key', scopes, caller });

    beforeEach(() => {
      mockApiKeyCreate.mockReset().mockResolvedValue({
        id: 'apk_1',
        name: 'Key',
        createdAt: new Date(),
        expiresAt: null,
      });
    });

    it.each([
      ['an API key', apiKeyCaller(['apiKey:create', 'risk:read']), 'risk:read'],
      ['an admin', sessionCaller(), 'organization:update'],
      [
        'an owner',
        sessionCaller({ userRoles: ['owner'] }),
        'organization:delete',
      ],
      [
        'a platform admin',
        sessionCaller({ isPlatformAdmin: true }),
        'risk:delete',
      ],
    ])('lets %s grant a scope it holds', async (_who, caller, scope) => {
      await create(caller, [scope]);

      expect(mockApiKeyCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ scopes: [scope] }),
        }),
      );
    });

    it.each([
      [
        'an API key',
        apiKeyCaller(['apiKey:create', 'risk:read']),
        'risk:delete',
      ],
      ['an API key without scopes', apiKeyCaller([]), 'risk:read'],
      ['an API key with unknown scopes', apiKeyCaller(undefined), 'risk:read'],
      ['an admin', sessionCaller(), 'organization:delete'],
      [
        'a member without roles',
        sessionCaller({ userRoles: null }),
        'risk:read',
      ],
      [
        'an unknown service token',
        sessionCaller({
          authType: 'service',
          isServiceToken: true,
          userRoles: null,
        }),
        'risk:read',
      ],
    ])(
      'refuses when %s grants a scope it does not hold',
      async (_who, caller, scope) => {
        await expect(create(caller, ['apiKey:read', scope])).rejects.toThrow(
          ForbiddenException,
        );
        expect(mockApiKeyCreate).not.toHaveBeenCalled();
      },
    );
  });

  describe('getGrantableScopes', () => {
    it('lists only the scopes the caller holds', async () => {
      await expect(
        service.getGrantableScopes(
          apiKeyCaller(['risk:read', 'apiKey:create']),
        ),
      ).resolves.toEqual(['risk:read', 'apiKey:create']);
      await expect(
        service.getGrantableScopes(sessionCaller()),
      ).resolves.toEqual([
        'organization:read',
        'organization:update',
        'finding:read',
        'finding:update',
        'apiKey:create',
        'apiKey:read',
        'apiKey:delete',
      ]);
    });

    it('lets the caller create a key with every scope it lists', async () => {
      mockApiKeyCreate.mockResolvedValue({
        id: 'apk_1',
        name: 'Key',
        createdAt: new Date(),
        expiresAt: null,
      });
      const caller = sessionCaller();
      const scopes = await service.getGrantableScopes(caller);

      await expect(
        service.create({
          organizationId: 'org_1',
          name: 'Full',
          scopes,
          caller,
        }),
      ).resolves.toEqual(expect.objectContaining({ id: 'apk_1' }));
    });
  });
});
