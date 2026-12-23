const mockUserFindUnique = jest.fn();
const mockInvitationFindFirst = jest.fn();

jest.mock('@db', () => ({
  db: {
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    invitation: {
      findFirst: (...a: unknown[]) => mockInvitationFindFirst(...a),
    },
  },
}));

import {
  mayCreateOrganization,
  mayRegister,
  sendSignInEmail,
} from './registration-policy';

const originalEnv = { ...process.env };

/** Lets work that was started without being awaited finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  jest.clearAllMocks();
  process.env.SELF_HOSTED = 'true';
  delete process.env.AUTH_ALLOWED_EMAILS;
  mockUserFindUnique.mockResolvedValue(null);
  mockInvitationFindFirst.mockResolvedValue(null);
});

afterAll(() => {
  process.env = originalEnv;
});

describe('mayRegister', () => {
  it('refuses an address without an invitation or allowlist entry', async () => {
    await expect(mayRegister('new@example.com')).resolves.toBe(false);
  });

  it('admits an address with a pending, unexpired invitation', async () => {
    mockInvitationFindFirst.mockResolvedValue({ id: 'inv_1' });

    await expect(mayRegister('Invited@Example.com')).resolves.toBe(true);
    expect(mockInvitationFindFirst).toHaveBeenCalledWith({
      where: {
        email: 'invited@example.com',
        status: 'pending',
        expiresAt: { gt: expect.any(Date) },
      },
      select: { id: true },
    });
  });

  it.each([
    ['a listed address', 'owner@example.com', true],
    ['a listed address in another case', 'Owner@Example.COM', true],
    ['an address on a listed domain', 'anyone@corp.example', true],
    ['another address on the same domain', 'other@example.com', false],
    ['a subdomain of a listed domain', 'a@sub.corp.example', false],
    ['a domain that ends like a listed one', 'a@notcorp.example', false],
    ['a domain listed without @', 'a@bare.example', false],
  ])('%s: %s -> %s', async (_label, email, expected) => {
    process.env.AUTH_ALLOWED_EMAILS =
      ' owner@example.com, @corp.example ,bare.example,';

    await expect(mayRegister(email)).resolves.toBe(expected);
  });

  it('admits everyone when the instance is not self-hosted', async () => {
    delete process.env.SELF_HOSTED;

    await expect(mayRegister('new@example.com')).resolves.toBe(true);
    expect(mockInvitationFindFirst).not.toHaveBeenCalled();
  });
});

describe('mayCreateOrganization', () => {
  beforeEach(() => {
    process.env.AUTH_ALLOWED_EMAILS = '@corp.example';
  });

  it('allows a verified address on the allowlist', () => {
    expect(
      mayCreateOrganization({ email: 'a@corp.example', emailVerified: true }),
    ).toBe(true);
  });

  it('refuses a listed address that is not verified', () => {
    expect(
      mayCreateOrganization({ email: 'a@corp.example', emailVerified: false }),
    ).toBe(false);
  });

  it('refuses an address that is not listed, invited or not', () => {
    mockInvitationFindFirst.mockResolvedValue({ id: 'inv_1' });
    expect(
      mayCreateOrganization({ email: 'a@example.com', emailVerified: true }),
    ).toBe(false);
  });

  it('allows everyone when the instance is not self-hosted', () => {
    delete process.env.SELF_HOSTED;
    expect(
      mayCreateOrganization({ email: 'a@example.com', emailVerified: false }),
    ).toBe(true);
  });
});

describe('sendSignInEmail', () => {
  const send = jest.fn();

  beforeEach(() => {
    send.mockResolvedValue(undefined);
  });

  it('sends to an existing user', async () => {
    mockUserFindUnique.mockResolvedValue({ id: 'usr_1' });

    await sendSignInEmail({ email: 'User@Example.com', send });
    await settle();

    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { email: 'user@example.com' },
      select: { id: true },
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends to an invited address that has no account yet', async () => {
    mockInvitationFindFirst.mockResolvedValue({ id: 'inv_1' });

    await sendSignInEmail({ email: 'invited@example.com', send });
    await settle();

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends nothing to an unknown address and resolves the same way', async () => {
    await expect(
      sendSignInEmail({ email: 'unknown@example.com', send }),
    ).resolves.toBeUndefined();
    await settle();

    expect(send).not.toHaveBeenCalled();
  });

  it('resolves before the lookup and the delivery finish', async () => {
    mockUserFindUnique.mockReturnValue(new Promise(() => {}));

    await expect(
      sendSignInEmail({ email: 'user@example.com', send }),
    ).resolves.toBeUndefined();
  });

  it('logs a delivery failure instead of returning it', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('mail server unavailable');
    mockUserFindUnique.mockResolvedValue({ id: 'usr_1' });
    send.mockRejectedValue(failure);

    await expect(
      sendSignInEmail({ email: 'user@example.com', send }),
    ).resolves.toBeUndefined();
    await settle();

    expect(log).toHaveBeenCalledWith(expect.any(String), failure);
    log.mockRestore();
  });

  it('awaits delivery for every address when not self-hosted', async () => {
    delete process.env.SELF_HOSTED;
    send.mockRejectedValue(new Error('mail server unavailable'));

    await expect(
      sendSignInEmail({ email: 'unknown@example.com', send }),
    ).rejects.toThrow('mail server unavailable');
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });
});
