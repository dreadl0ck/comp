/**
 * Checks how auth.server.ts configures better-auth. better-auth itself is stubbed
 * (ESM-only); test/auth-local runs the real one against Postgres.
 */
const mockUserFindUnique = jest.fn();
const mockInvitationFindFirst = jest.fn();
const mockTriggerEmail = jest.fn();

jest.mock('../config/load-env', () => ({}));
jest.mock('@db', () => ({
  db: {
    $extends: jest.fn(),
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    invitation: {
      findFirst: (...a: unknown[]) => mockInvitationFindFirst(...a),
    },
  },
}));
jest.mock('better-auth', () => ({
  betterAuth: (options: unknown) => ({ options }),
}));
jest.mock('better-auth/adapters/prisma', () => ({ prismaAdapter: jest.fn() }));
jest.mock('better-auth/api', () => ({
  createAuthMiddleware: (handler: unknown) => handler,
  getSessionFromCtx: jest.fn(),
  APIError: class APIError extends Error {
    constructor(
      readonly status: string,
      readonly body: { code: string; message: string },
    ) {
      super(body.message);
    }
  },
}));
jest.mock('better-auth/plugins', () => {
  const plugin = (id: string) => (options: unknown) => ({ id, options });
  return {
    admin: plugin('admin'),
    bearer: plugin('bearer'),
    emailOTP: plugin('email-otp'),
    magicLink: plugin('magic-link'),
    multiSession: plugin('multi-session'),
    organization: plugin('organization'),
  };
});
jest.mock('@trycompai/auth', () => ({ ac: {}, allRoles: {} }));
jest.mock('@trycompai/email', () => ({
  ChangeEmailConfirmationEmail: jest.fn(),
  MagicLinkEmail: jest.fn(),
  OTPVerificationEmail: jest.fn(),
  VerifyEmail: jest.fn(),
}));
jest.mock('../email/templates/invite-member', () => ({
  InviteEmail: jest.fn(),
}));
jest.mock('../email/trigger-email', () => ({
  triggerEmail: (...a: unknown[]) => mockTriggerEmail(...a),
}));
jest.mock('./auth-setup', () => ({
  getCookieDomain: () => undefined,
  socialProviders: {},
  validateSecurityConfig: jest.fn(),
}));
jest.mock('./mcp-config', () => ({
  mcpPlugins: () => [],
  readMcpConfig: () => null,
}));
jest.mock('./mcp-token', () => ({ resolveMcpToken: jest.fn() }));

import { auth } from './auth.server';

interface StubbedPlugin {
  id: string;
  options: Record<string, unknown> & {
    sendMagicLink: (data: { email: string; url: string }) => Promise<void>;
    sendVerificationOTP: (data: {
      email: string;
      otp: string;
    }) => Promise<void>;
    allowUserToCreateOrganization: (user: {
      email: string;
      emailVerified: boolean;
    }) => boolean;
  };
}

const plugin = (id: string) => {
  const plugins = auth.options.plugins as unknown as StubbedPlugin[];
  return plugins.find((candidate) => candidate.id === id)!.options;
};
const createUserHook = (user: { email: string }): Promise<unknown> => {
  const { before } = auth.options.databaseHooks.user.create;
  return (before as unknown as (data: { email: string }) => Promise<unknown>)(
    user,
  );
};

const settle = () => new Promise((resolve) => setImmediate(resolve));
const originalEnv = { ...process.env };

beforeEach(() => {
  jest.clearAllMocks();
  process.env.SELF_HOSTED = 'true';
  process.env.AUTH_ALLOWED_EMAILS = 'owner@example.com';
  delete process.env.LOG_MAGIC_LINKS;
  mockUserFindUnique.mockResolvedValue(null);
  mockInvitationFindFirst.mockResolvedValue(null);
  mockTriggerEmail.mockResolvedValue({ id: 'mail_1' });
});

afterAll(() => {
  process.env = originalEnv;
});

describe('account creation', () => {
  it('is refused for an address that is neither invited nor listed', async () => {
    await expect(
      createUserHook({ email: 'new@example.com' }),
    ).rejects.toMatchObject({
      status: 'FORBIDDEN',
      body: { code: 'REGISTRATION_NOT_ALLOWED' },
    });
  });

  it('proceeds for an invited address', async () => {
    mockInvitationFindFirst.mockResolvedValue({ id: 'inv_1' });
    await expect(
      createUserHook({ email: 'invited@example.com' }),
    ).resolves.toBeUndefined();
  });

  it('proceeds for a listed address', async () => {
    await expect(
      createUserHook({ email: 'owner@example.com' }),
    ).resolves.toBeUndefined();
  });
});

describe('sign-in mail', () => {
  const requests: Array<[string, (email: string) => Promise<void>]> = [
    [
      'magic link',
      (email) =>
        plugin('magic-link').sendMagicLink({
          email,
          url: 'https://x.test/verify',
        }),
    ],
    [
      'one-time code',
      (email) =>
        plugin('email-otp').sendVerificationOTP({ email, otp: '123456' }),
    ],
  ];

  it.each(requests)(
    '%s: same result for known and unknown addresses',
    async (_name, request) => {
      mockUserFindUnique.mockImplementation(
        ({ where }: { where: { email: string } }) =>
          Promise.resolve(
            where.email === 'known@example.com' ? { id: 'usr_1' } : null,
          ),
      );

      await expect(request('known@example.com')).resolves.toBeUndefined();
      await expect(request('unknown@example.com')).resolves.toBeUndefined();
      await settle();

      expect(mockTriggerEmail.mock.calls.map(([mail]) => mail.to)).toEqual([
        'known@example.com',
      ]);
    },
  );

  it.each(requests)(
    '%s: a delivery failure does not reach the caller',
    async (_name, request) => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockUserFindUnique.mockResolvedValue({ id: 'usr_1' });
      mockTriggerEmail.mockRejectedValue(new Error('mail server unavailable'));

      await expect(request('known@example.com')).resolves.toBeUndefined();
      await settle();

      expect(log).toHaveBeenCalled();
      log.mockRestore();
    },
  );
});

describe('organization plugin', () => {
  it('lets only listed addresses create organizations', () => {
    const { allowUserToCreateOrganization } = plugin('organization');

    expect(
      allowUserToCreateOrganization({
        email: 'owner@example.com',
        emailVerified: true,
      }),
    ).toBe(true);
    expect(
      allowUserToCreateOrganization({
        email: 'member@example.com',
        emailVerified: true,
      }),
    ).toBe(false);
  });

  it('requires a verified email to act on an invitation', () => {
    expect(plugin('organization').requireEmailVerificationOnInvitation).toBe(
      true,
    );
  });
});
