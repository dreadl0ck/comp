import { APIError, getSessionFromCtx } from 'better-auth/api';
import { db } from '@db';
import {
  createRoleCheck,
  parseRoles,
} from '../people/utils/role-authorization';

const refuse = (message: string) => new APIError('FORBIDDEN', { message });

/**
 * better-auth does not know Comp's `deactivated` flag. Reading members through
 * this client leaves a deactivated member without rights in all its routes.
 */
export function withoutDeactivatedMembers(client: typeof db) {
  const activeOnly = <T extends { where?: object }>(args: T): T => ({
    ...args,
    where: { AND: [args.where ?? {}, { deactivated: false }] },
  });
  return client.$extends({
    query: {
      member: {
        findFirst: ({ args, query }) => query(activeOnly(args)),
        findMany: ({ args, query }) => query(activeOnly(args)),
        count: ({ args, query }) => query(activeOnly(args)),
        // Deleting the row clears `createdByMemberId`, so end the keys first.
        delete: async ({ args, query }) => {
          await client.apiKey.updateMany({
            where: { createdBy: { is: args.where } },
            data: { isActive: false },
          });
          return query(args);
        },
      },
    },
  });
}

/** Throws unless the user may give these roles in this organization. */
async function requireAssignableRoles({
  userId,
  organizationId,
  roles,
}: {
  userId: string;
  organizationId: string;
  roles: string[];
}): Promise<void> {
  const member = await db.member.findFirst({
    where: { userId, organizationId, deactivated: false },
    select: { role: true },
  });
  if (!member) throw refuse('You are not a member of this organization');

  const checkRoles = await createRoleCheck({
    organizationId,
    callerRole: member.role,
  });
  const error = checkRoles(roles);
  if (error) throw refuse(error);
}

/**
 * Whether an invitation still stands. Its inviter must be able to give the role
 * today, which also stops invitations from before this check. Platform admins
 * invite into organizations they do not belong to.
 */
export async function requireValidInviter(invitation: {
  organizationId: string;
  inviterId: string;
  role?: string | null;
}): Promise<void> {
  const inviter = await db.user.findUnique({
    where: { id: invitation.inviterId },
    select: { role: true },
  });
  if (inviter?.role === 'admin') return;
  await requireAssignableRoles({
    userId: invitation.inviterId,
    organizationId: invitation.organizationId,
    roles: parseRoles(invitation.role),
  });
}

export const organizationHooks = {
  beforeCreateInvitation: async ({
    invitation,
    inviter,
    organization,
  }: {
    invitation: { role: string };
    inviter: { id: string };
    organization: { id: string };
  }) => {
    await requireAssignableRoles({
      userId: inviter.id,
      organizationId: organization.id,
      roles: parseRoles(invitation.role),
    });
  },
  beforeAcceptInvitation: async ({
    invitation,
    user,
  }: {
    invitation: { organizationId: string; inviterId: string; role: string };
    user: { id: string };
  }) => {
    await requireValidInviter(invitation);
    // better-auth would add a second membership; the app's invite page merges.
    const existing = await db.member.findFirst({
      where: { userId: user.id, organizationId: invitation.organizationId },
      select: { id: true },
    });
    if (existing) {
      throw refuse('Open the invitation link to accept this invitation');
    }
  },
};

type EndpointContext = Parameters<typeof getSessionFromCtx>[0];

/** better-auth's own hook for role updates does not say who is asking. */
export async function authorizeRoleUpdate(ctx: EndpointContext): Promise<void> {
  const session = await getSessionFromCtx(ctx);
  if (!session) throw new APIError('UNAUTHORIZED');

  const body: unknown = ctx.body;
  const input = (body && typeof body === 'object' ? body : {}) as {
    memberId?: unknown;
    organizationId?: unknown;
    role?: unknown;
  };
  const organizationId =
    input.organizationId ||
    (session.session as { activeOrganizationId?: unknown })
      .activeOrganizationId;
  const roles = [input.role].flat();
  if (
    typeof organizationId !== 'string' ||
    typeof input.memberId !== 'string' ||
    !roles.every((role): role is string => typeof role === 'string')
  ) {
    throw new APIError('BAD_REQUEST', { message: 'Invalid role update' });
  }

  const target = await db.member.findFirst({
    where: { id: input.memberId, organizationId },
    select: { role: true },
  });
  if (!target)
    throw new APIError('BAD_REQUEST', { message: 'Member not found' });

  const current = parseRoles(target.role);
  const next = roles.flatMap(parseRoles);
  const isOwner = current.includes('owner');
  if (isOwner !== next.includes('owner')) {
    throw refuse(
      'Owner role can only be assigned via /organization/transfer-ownership',
    );
  }

  const caller = { userId: session.user.id, organizationId };
  // better-auth itself lets only an owner update an owner.
  const withoutOwner = (names: string[]) =>
    names.filter((role) => role !== 'owner');
  for (const names of [withoutOwner(current), withoutOwner(next)]) {
    if (names.length > 0) {
      await requireAssignableRoles({ ...caller, roles: names });
    }
  }
}
