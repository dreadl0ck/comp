jest.mock('@db', () => ({ db: {} }));
jest.mock('@upstash/redis', () => ({ Redis: jest.fn() }));

describe('Microsoft sign-in', () => {
  const originalEnv = process.env;
  afterAll(() => {
    process.env = originalEnv;
  });

  it.each([
    ['self-hosted without a tenant', 'true', undefined, false],
    ['self-hosted with a tenant', 'true', 'tenant', true],
    ['upstream without a tenant', undefined, undefined, true],
  ])('%s', (_name, selfHosted, tenant, enabled) => {
    process.env = {
      ...originalEnv,
      AUTH_MICROSOFT_CLIENT_ID: 'id',
      AUTH_MICROSOFT_CLIENT_SECRET: 'secret',
      SELF_HOSTED: selfHosted,
      AUTH_MICROSOFT_TENANT_ID: tenant,
    };
    if (!selfHosted) delete process.env.SELF_HOSTED;
    if (!tenant) delete process.env.AUTH_MICROSOFT_TENANT_ID;

    jest.isolateModules(() => {
      const { socialProviders } =
        require('./auth-setup') as typeof import('./auth-setup');
      expect('microsoft' in socialProviders).toBe(enabled);
    });
  });
});
