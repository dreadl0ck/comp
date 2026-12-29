import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { render } from '@react-email/render';
import type { ReactElement } from 'react';
import { LocalClient } from './http-client';
import './prisma.config';

// Comp's role rules inside better-auth's own organization routes, on a real DB.
mock.module('../../src/config/load-env', () => ({ ensureEnvLoaded() {} }));
const mail: { to: string; html: string }[] = [];
mock.module('../../src/email/trigger-email', () => ({
  triggerEmail: async (params: { to: string; react: ReactElement }) => {
    mail.push({ to: params.to, html: await render(params.react) });
    return { id: 'local' };
  },
}));
process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

const { auth } = await import('../../src/auth/auth.server');
const { db } = await import('../../prisma');
const { ApiKeyService } = await import('../../src/auth/api-key.service');
const { PeopleService } = await import('../../src/people/people.service');
const origin = process.env.BASE_URL!;
let server: ReturnType<typeof Bun.serve>;
let organizationId: string;
let sequence = 0;

const post = (client: LocalClient, path: string, data: unknown) =>
  client.post(`${origin}/api/auth/organization${path}`, { data });

async function signIn(email: string) {
  const client = new LocalClient(origin);
  await client.post(`${origin}/api/auth/sign-in/magic-link`, {
    data: { email, callbackURL: '/' },
  });
  const url = mail
    .findLast((item) => item.to === email)
    ?.html.match(/href="([^"]+magic-link\/verify[^"]+)"/)?.[1]
    .replaceAll('&amp;', '&');
  if (!url) throw new Error('No sign-in link was sent');
  await client.get(url);
  return client;
}

/** A signed-in member with this role in the current organization. */
async function member(role: string) {
  const email = `m${++sequence}@example.test`;
  const user = await db.user.create({
    data: { email, name: email, emailVerified: true },
  });
  const row = await db.member.create({
    data: { userId: user.id, organizationId, role },
  });
  const client = await signIn(email);
  return { ...row, email, client };
}

const invite = (client: LocalClient, role: string | string[], email?: string) =>
  post(client, '/invite-member', {
    email: email ?? `i${++sequence}@example.test`,
    role,
    organizationId,
  });

const setRole = (client: LocalClient, memberId: string, role: unknown) =>
  post(client, '/update-member-role', { memberId, role, organizationId });

const roleOf = async (id: string) =>
  (await db.member.findUniqueOrThrow({ where: { id } })).role;

beforeAll(() => {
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
beforeEach(async () => {
  const slug = `roles-${++sequence}`;
  const organization = await db.organization.create({
    data: { name: slug, slug },
  });
  organizationId = organization.id;
  await db.organizationRole.create({
    data: {
      organizationId,
      name: 'hr',
      permissions: JSON.stringify({
        member: ['create', 'read', 'update', 'delete'],
        invitation: ['create', 'read'],
        app: ['read'],
      }),
    },
  });
});

test('an auditor invites auditors only', async () => {
  const { client } = await member('auditor');
  for (const role of ['admin', 'employee', 'hr', ['auditor', 'admin']]) {
    expect((await invite(client, role)).status()).toBe(403);
  }
  expect(await db.invitation.count({ where: { organizationId } })).toBe(0);
  expect((await invite(client, 'auditor')).status()).toBe(200);
});

test('member rights alone do not reach admin, by invitation or role update', async () => {
  const hr = await member('hr');
  const employee = await member('employee');
  const admin = await member('admin');

  expect((await invite(hr.client, 'admin')).status()).toBe(403);
  expect((await setRole(hr.client, hr.id, 'admin')).status()).toBe(403);
  expect((await setRole(hr.client, employee.id, ['admin'])).status()).toBe(403);
  expect((await setRole(hr.client, employee.id, 'hr, admin')).status()).toBe(
    403,
  );
  expect((await setRole(hr.client, admin.id, 'employee')).status()).toBe(403);
  expect(await roleOf(hr.id)).toBe('hr');
  expect(await roleOf(admin.id)).toBe('admin');

  expect((await setRole(hr.client, employee.id, 'contractor')).status()).toBe(
    200,
  );
  expect((await invite(hr.client, 'employee')).status()).toBe(200);
});

test('owners and admins keep managing roles; ownership does not move', async () => {
  const owner = await member('owner');
  const admin = await member('admin');
  const employee = await member('employee');

  expect((await setRole(admin.client, employee.id, 'auditor')).status()).toBe(
    200,
  );
  expect((await setRole(owner.client, employee.id, ['admin'])).status()).toBe(
    200,
  );
  expect(await roleOf(employee.id)).toBe('admin');
  expect((await invite(admin.client, ['admin', 'employee'])).status()).toBe(
    200,
  );
  expect((await setRole(owner.client, employee.id, 'owner')).status()).toBe(
    403,
  );
  expect((await setRole(admin.client, owner.id, 'admin')).status()).toBe(403);
  expect(
    (await setRole(owner.client, owner.id, ['owner', 'employee'])).status(),
  ).toBe(200);
});

test('a pending invitation counts only while its inviter could send it', async () => {
  const auditor = await member('auditor');
  const admin = await member('admin');
  const accept = async (inviterId: string, role: string) => {
    const email = `p${++sequence}@example.test`;
    const invitation = await db.invitation.create({
      data: {
        email,
        role,
        inviterId,
        organizationId,
        status: 'pending',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const client = await signIn(email);
    return (
      await post(client, '/accept-invitation', { invitationId: invitation.id })
    ).status();
  };

  expect(await accept(auditor.userId, 'admin')).toBe(403);
  expect(await accept(admin.userId, 'owner')).toBe(403);
  expect(await accept(auditor.userId, 'auditor')).toBe(200);
  expect(await accept(admin.userId, 'admin')).toBe(200);

  await db.member.update({
    where: { id: admin.id },
    data: { deactivated: true },
  });
  expect(await accept(admin.userId, 'admin')).toBe(403);

  const staff = await db.user.create({
    data: {
      email: `s${++sequence}@example.test`,
      name: 's',
      emailVerified: true,
      role: 'admin',
    },
  });
  expect(await accept(staff.id, 'owner')).toBe(200);
});

test('a deactivated member has no rights in any organization route', async () => {
  const admin = await member('admin');
  const employee = await member('employee');
  await db.member.update({
    where: { id: admin.id },
    data: { deactivated: true },
  });
  const { client } = admin;

  const get = (path: string) =>
    client.get(`${origin}/api/auth/organization${path}`);
  const query = `?organizationId=${organizationId}`;
  const answers = [
    await invite(client, 'employee'),
    await setRole(client, employee.id, 'contractor'),
    await post(client, '/remove-member', {
      memberIdOrEmail: employee.id,
      organizationId,
    }),
    await post(client, '/update', { data: { name: 'x' }, organizationId }),
    await post(client, '/create-role', {
      role: 'extra',
      permission: { member: ['read'] },
      organizationId,
    }),
    await post(client, '/has-permission', {
      permissions: { member: ['read'] },
      organizationId,
    }),
    await get(`/list-members${query}`),
    await get(`/list-invitations${query}`),
    await get(`/list-roles${query}`),
    await get(`/get-active-member-role${query}`),
    await get('/get-active-member'),
    await get(`/get-full-organization${query}`),
    await post(client, '/set-active', { organizationId }),
  ];
  for (const answer of answers) {
    expect([400, 401, 403]).toContain(answer.status());
  }
  expect(await (await get('/list')).json()).toEqual([]);

  const again = await signIn(admin.email);
  const session = await again.get(`${origin}/api/auth/get-session`);
  expect(
    (await session.json()).session.activeOrganizationId ?? null,
  ).toBeNull();
  expect(await roleOf(employee.id)).toBe('employee');
});

test('API keys end with the membership of their creator', async () => {
  const keys = new ApiKeyService();
  const create = async (createdByMemberId: string | null) =>
    (
      await keys.create({
        organizationId,
        name: 'k',
        scopes: ['member:read'],
        createdByMemberId,
        caller: {
          organizationId,
          authType: 'session',
          isApiKey: false,
          isPlatformAdmin: true,
          userRoles: null,
        },
      })
    ).key;
  const owner = await member('owner');
  const admin = await member('admin');
  const removed = await member('admin');
  const key = await create(admin.id);
  const removedKey = await create(removed.id);
  const legacy = await create(null);
  for (const each of [key, removedKey, legacy]) {
    expect(await keys.validateApiKey(each)).not.toBeNull();
  }

  await db.member.update({
    where: { id: admin.id },
    data: { deactivated: true },
  });
  const removal = await post(owner.client, '/remove-member', {
    memberIdOrEmail: removed.id,
    organizationId,
  });
  expect(removal.status()).toBe(200);

  expect(await keys.validateApiKey(key)).toBeNull();
  expect(await keys.validateApiKey(removedKey)).toBeNull();
  expect(await keys.validateApiKey(legacy)).not.toBeNull();
});

test('only an owner changes the login email of an owner or platform admin', async () => {
  const people = Object.assign(Object.create(PeopleService.prototype), {
    logger: console,
  }) as InstanceType<typeof PeopleService>;
  const change = (id: string, caller: { callerRole: string }) =>
    people.updateById(
      id,
      organizationId,
      { email: `n${++sequence}@example.test` },
      undefined,
      caller,
    );
  const owner = await member('owner');
  const admin = await member('admin');
  const staff = await member('employee');
  await db.user.update({
    where: { id: staff.userId },
    data: { role: 'admin' },
  });
  const employee = await member('employee');
  const apiKey = {
    callerRole: '',
    isApiKey: true,
    apiKeyScopes: ['member:update'],
  };

  await expect(change(owner.id, { callerRole: 'admin' })).rejects.toThrow();
  await expect(change(staff.id, { callerRole: 'admin' })).rejects.toThrow();
  await expect(change(admin.id, { callerRole: 'hr' })).rejects.toThrow();
  await expect(change(admin.id, apiKey)).rejects.toThrow();
  await expect(change(owner.id, apiKey)).rejects.toThrow();

  await change(employee.id, apiKey);
  await change(admin.id, { callerRole: 'admin' });
  await change(owner.id, { callerRole: 'owner' });
  await change(staff.id, { callerRole: 'owner' });
});
