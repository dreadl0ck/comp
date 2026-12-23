import { db } from '@db';

/**
 * Who may get an account on a self-hosted instance (SELF_HOSTED=true): addresses
 * on AUTH_ALLOWED_EMAILS and addresses with a pending invitation. Without
 * SELF_HOSTED every check below allows, as upstream does.
 */
const isSelfHosted = (): boolean => process.env.SELF_HOSTED === 'true';

/** AUTH_ALLOWED_EMAILS is comma-separated: full addresses, or `@domain` entries. */
function isAllowlisted(email: string): boolean {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at < 1) return false;

  const domain = address.slice(at);
  return (process.env.AUTH_ALLOWED_EMAILS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .some((entry) => entry === address || entry === domain);
}

/** Whether an account may be created for this address. */
export async function mayRegister(email: string): Promise<boolean> {
  if (!isSelfHosted() || isAllowlisted(email)) return true;

  const invitation = await db.invitation.findFirst({
    where: {
      // Invitations are stored lowercased, so this can be an exact match.
      email: email.trim().toLowerCase(),
      status: 'pending',
      expiresAt: { gt: new Date() },
    },
    select: { id: true },
  });
  return invitation !== null;
}

/** An invitation admits someone to one organization, not to creating others. */
export function mayCreateOrganization(user: {
  email: string;
  emailVerified: boolean;
}): boolean {
  if (!isSelfHosted()) return true;
  return user.emailVerified && isAllowlisted(user.email);
}

async function canSignIn(email: string): Promise<boolean> {
  const user = await db.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: { id: true },
  });
  return user !== null || (await mayRegister(email));
}

/**
 * Sends sign-in mail to addresses that can sign in. When self-hosted, neither the
 * lookup nor the delivery is awaited, so every address gets the same response.
 */
export async function sendSignInEmail({
  email,
  send,
}: {
  email: string;
  send: () => Promise<unknown>;
}): Promise<void> {
  if (!isSelfHosted()) {
    await send();
    return;
  }

  void (async () => {
    if (await canSignIn(email)) await send();
  })().catch((error) => {
    console.error('[Auth] Sign-in email was not sent:', error);
  });
}
