import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { render } from '@react-email/render';
import type { ReactElement } from 'react';
import type { TimelinesService } from '../../src/timelines/timelines.service';
import { LocalClient } from './http-client';
import './prisma.config';

// Self-hosted registration, with real better-auth, hooks, invite service and DB.
process.env.SELF_HOSTED = 'true';
process.env.AUTH_ALLOWED_EMAILS = 'owner@example.test, @corp.example.test';

mock.module('../../src/config/load-env', () => ({ ensureEnvLoaded() {} }));
const mail: { to: string; html: string }[] = [];
mock.module('../../src/email/trigger-email', () => ({
  triggerEmail: async (params: { to: string; react: ReactElement }) => {
    if (!params.to.endsWith('example.test'))
      throw new Error('Non-fixture mail recipient');
    mail.push({ to: params.to, html: await render(params.react) });
    return { id: `local-${mail.length}` };
  },
}));
process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

const { auth } = await import('../../src/auth/auth.server');
const { db } = await import('../../prisma');
const { PeopleInviteService } =
  await import('../../src/people/people-invite.service');
const { MemberQueries } = await import('../../src/people/utils/member-queries');
const origin = process.env.BASE_URL!;
const invites = new PeopleInviteService({
  reconcileAutoPhasesForOrganization: async () => {},
} as unknown as TimelinesService);
let server: ReturnType<typeof Bun.serve>;
let ownerId: string;
let organizationId: string;

const post = (client: LocalClient, path: string, data: unknown) =>
  client.post(`${origin}/api/auth${path}`, { data });
const session = async (client: LocalClient) =>
  (await client.get(`${origin}/api/auth/get-session`)).json();

/** Mail is sent after the response, so give it a moment to arrive. */
async function mailTo(email: string) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const item = mail.findLast((candidate) => candidate.to === email);
    if (item) return item.html;
    await Bun.sleep(20);
  }
  return null;
}

async function signInByLink(email: string) {
  const client = new LocalClient(origin);
  await post(client, '/sign-in/magic-link', { email, callbackURL: '/' });
  const url = (await mailTo(email))
    ?.match(/href="([^"]+magic-link\/verify[^"]+)"/)?.[1]
    .replaceAll('&amp;', '&');
  if (!url) throw new Error('No sign-in link was sent');
  await client.get(url);
  return client;
}

async function signInByCode(email: string) {
  const client = new LocalClient(origin);
  await post(client, '/email-otp/send-verification-otp', {
    email,
    type: 'sign-in',
  });
  const otp = (await mailTo(email))?.match(/\b\d{6}\b/)?.[0];
  if (!otp) throw new Error('No sign-in code was sent');
  const response = await post(client, '/sign-in/email-otp', { email, otp });
  expect(response.status()).toBe(200);
  return client;
}

/** Invites through the People flow; invitation mail is not what is under test. */
async function invite(email: string, role: string) {
  const [result] = await invites.inviteMembers({
    organizationId,
    invites: [{ email, roles: [role] }],
    callerUserId: ownerId,
    callerRole: 'owner',
  });
  expect(result).toMatchObject({ email, success: true });
  mail.length = 0;
}

beforeAll(async () => {
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 42411,
    fetch: (request) =>
      new URL(request.url).pathname.startsWith('/api/auth/')
        ? auth.handler(request)
        : new Response('ok'),
  });
});

afterAll(async () => {
  server?.stop(true);
  await db.$disconnect();
});

test('an allowlisted address gets an account and can create an organization', async () => {
  const client = await signInByLink('owner@example.test');
  ownerId = (await session(client)).user.id;

  const created = await post(client, '/organization/create', {
    name: 'Local',
    slug: 'registration-local',
  });
  expect(created.status()).toBe(200);
  organizationId = (await created.json()).id;

  const colleague = await signInByCode('colleague@corp.example.test');
  expect((await session(colleague)).user.emailVerified).toBe(true);
});

test('known and unknown addresses get the same answers', async () => {
  const requests = [
    ['/sign-in/magic-link', { callbackURL: '/' }],
    ['/email-otp/send-verification-otp', { type: 'sign-in' }],
    ['/sign-in/email-otp', { otp: 'wrong!' }],
  ] as const;

  for (const [path, body] of requests) {
    const answers: { status: number; body: unknown }[] = [];
    for (const email of ['owner@example.test', 'unknown@example.test']) {
      const response = await post(new LocalClient(origin), path, {
        ...body,
        email,
      });
      answers.push({ status: response.status(), body: await response.json() });
    }
    expect(answers[1]).toEqual(answers[0]);
  }
  await Bun.sleep(200);
  expect(mail.some(({ to }) => to === 'unknown@example.test')).toBe(false);
});

test('an unknown address gets no account even with a valid link or code', async () => {
  const email = 'stranger@example.test';
  const client = new LocalClient(origin);

  await post(client, '/sign-in/magic-link', { email, callbackURL: '/' });
  const link = await db.verification.findFirstOrThrow({
    where: { value: { contains: email } },
  });
  const token = link.identifier.replace('magic-link:', '');
  const verified = await client.get(
    `${origin}/api/auth/magic-link/verify?token=${token}&callbackURL=/`,
    { maxRedirects: 0 },
  );
  expect(verified.headers().location).toContain(
    'error=REGISTRATION_NOT_ALLOWED',
  );

  await post(client, '/email-otp/send-verification-otp', {
    email,
    type: 'sign-in',
  });
  const code = await db.verification.findFirstOrThrow({
    where: { identifier: { endsWith: email } },
  });
  const signIn = await post(client, '/sign-in/email-otp', {
    email,
    otp: code.value.split(':')[0],
  });
  expect(signIn.status()).toBe(403);
  expect((await signIn.json()).code).toBe('REGISTRATION_NOT_ALLOWED');

  expect(await session(client)).toBeNull();
  expect(await db.user.count({ where: { email } })).toBe(0);
});

for (const [role, signIn] of [
  ['admin', signInByLink],
  ['auditor', signInByCode],
] as const) {
  test(`an invited ${role} signs up, accepts and cannot create organizations`, async () => {
    const email = `${role}@example.test`;
    await invite(email, role);
    const invitation = await db.invitation.findFirstOrThrow({
      where: { email },
    });

    const client = await signIn(email);
    const accepted = await post(client, '/organization/accept-invitation', {
      invitationId: invitation.id,
    });
    expect(accepted.status()).toBe(200);
    const { user } = await session(client);
    expect(
      await db.member.findFirst({ where: { userId: user.id } }),
    ).toMatchObject({ organizationId, role });

    const created = await post(client, '/organization/create', {
      name: 'Other',
      slug: `other-${role}`,
    });
    expect(created.status()).toBe(403);
  });
}

test('an invited employee signs in with a one-time code, as on the portal', async () => {
  await invite('employee@example.test', 'employee');

  const client = await signInByCode('employee@example.test');

  expect((await session(client)).session.activeOrganizationId).toBe(
    organizationId,
  );
});

test('an expired invitation does not admit a new account', async () => {
  const email = 'late@example.test';
  await invite(email, 'admin');
  await db.invitation.updateMany({
    where: { email },
    data: { expiresAt: new Date(0) },
  });

  const response = await post(new LocalClient(origin), '/sign-in/magic-link', {
    email,
    callbackURL: '/',
  });
  expect(response.status()).toBe(200);
  await Bun.sleep(200);
  expect(mail).toEqual([]);
});

test('a login email change ends sessions; the new address verifies by signing in', async () => {
  const client = await signInByCode('employee@example.test');
  const { user } = await session(client);
  const member = await db.member.findFirstOrThrow({
    where: { userId: user.id },
  });

  const updated = await MemberQueries.updateMember(member.id, organizationId, {
    email: 'renamed@example.test',
  });
  expect(updated.user.emailVerified).toBe(false);
  expect(await session(client)).toBeNull();
  expect(await db.session.count({ where: { userId: user.id } })).toBe(0);

  const renamed = await signInByCode('renamed@example.test');
  expect((await session(renamed)).user).toMatchObject({
    id: user.id,
    emailVerified: true,
  });
});

test('an unverified address cannot accept an invitation, also after a re-invite', async () => {
  const email = 'unverified@example.test';
  await invite(email, 'admin');
  const invitation = await db.invitation.findFirstOrThrow({ where: { email } });
  const client = await signInByLink(email);
  await db.user.update({ where: { email }, data: { emailVerified: false } });

  const refused = await post(client, '/organization/accept-invitation', {
    invitationId: invitation.id,
  });
  expect(refused.status()).toBe(403);
  expect((await refused.json()).code).toContain('EMAIL_VERIFICATION_REQUIRED');

  await invite(email, 'admin');
  expect(await session(client)).toBeNull();
});
