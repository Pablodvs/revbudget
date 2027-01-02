import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, like } from 'drizzle-orm';
import { db } from '../db';
import { user } from '../db/schema';
import { ensureMigrated } from '../test/db';
import { auth } from './auth';

const EMAIL = 'auth-cookie-test@example.com';
const PASSWORD = 'auth-cookie-password-123';

// Signs a fresh user in and prints the session Set-Cookie header.
const signInScript = (email: string) => `
  const { runMigrations } = await import(${JSON.stringify(join(import.meta.dir, '../db/migrate.ts'))});
  const { db } = await import(${JSON.stringify(join(import.meta.dir, '../db/index.ts'))});
  runMigrations(db);
  const { auth } = await import(${JSON.stringify(join(import.meta.dir, 'auth.ts'))});
  const body = { email: ${JSON.stringify(email)}, password: ${JSON.stringify(PASSWORD)} };
  await auth.api.createUser({ body: { ...body, name: 'Cookie Test' } });
  const res = await auth.api.signInEmail({ body, asResponse: true });
  console.log(res.headers.get('set-cookie'));
`;

// Failed sign-ins through the app as Bun would serve it (see index.ts): six
// from one socket, each claiming a different client IP, then one from another
// socket. Prints the statuses.
const rotatingSignInScript = (method: string, login: Record<string, string>) => `
  const { runMigrations } = await import(${JSON.stringify(join(import.meta.dir, '../db/migrate.ts'))});
  const { db } = await import(${JSON.stringify(join(import.meta.dir, '../db/index.ts'))});
  runMigrations(db);
  const { app } = await import(${JSON.stringify(join(import.meta.dir, '../app.ts'))});
  const signIn = async (socketIp, claimedIp) => {
    const req = new Request('http://budget.lan/api/auth/sign-in/${method}', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://budget.lan',
        'X-Forwarded-For': claimedIp,
        'X-Revbudget-Client-Ip': claimedIp,
      },
      body: ${JSON.stringify(JSON.stringify({ ...login, password: 'wrong-password-123' }))},
    });
    const server = { requestIP: () => ({ address: socketIp, family: 'IPv4', port: 1 }) };
    return (await app.fetch(req, server)).status;
  };
  const statuses = [];
  for (let i = 1; i <= 6; i++) statuses.push(await signIn('203.0.113.9', '198.51.100.' + i));
  statuses.push(await signIn('203.0.113.10', '198.51.100.1'));
  console.log(JSON.stringify(statuses));
  process.exit(0);
`;

beforeAll(() => {
  ensureMigrated();
});

afterAll(async () => {
  await db.delete(user).where(eq(user.email, EMAIL));
});

describe('session cookie', () => {
  test('expires after 7 days', async () => {
    await auth.api.createUser({ body: { email: EMAIL, password: PASSWORD, name: 'Cookie Test' } });
    const res = await auth.api.signInEmail({
      body: { email: EMAIL, password: PASSWORD },
      asResponse: true,
    });
    expect(res.headers.get('set-cookie')).toContain(`Max-Age=${7 * 24 * 60 * 60};`);
  });

  // A fresh process: auth.ts reads NODE_ENV from config once, at import.
  test.each([
    ['in production even when the base URL is http', 'production', 'http://budget.lan'],
    ['outside production when the base URL is https', 'development', 'https://budget.lan'],
  ])('is Secure %s', (_, nodeEnv, baseUrl) => {
    const dir = mkdtempSync(join(tmpdir(), 'revbudget-auth-'));
    try {
      const proc = Bun.spawnSync([process.execPath, '-e', signInScript(EMAIL)], {
        cwd: dir,
        env: {
          ...process.env,
          NODE_ENV: nodeEnv,
          BETTER_AUTH_URL: baseUrl,
          DASHBOARD_ORIGIN: baseUrl,
          DATABASE_URL: join(dir, 'auth.db'),
        },
      });
      const setCookie = proc.stdout.toString();
      expect(proc.exitCode).toBe(0);
      expect(setCookie).toContain('__Secure-better-auth.session_token=');
      expect(setCookie).toMatch(/;\s*Secure/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('username sign-in', () => {
  const ADMIN = { email: 'username-admin@example.com', username: 'the.admin' };
  const MEMBER = { email: 'username-member@example.com', username: 'some_member' };
  const NO_USERNAME = { email: 'username-none@example.com' };
  const ORIGIN = 'http://localhost:5173';
  let adminCookie = '';
  let memberId = '';

  const post = (path: string, body: unknown, cookie = '') =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: cookie },
        body: JSON.stringify(body),
      }),
    );
  const signIn = (username: string, password = PASSWORD) =>
    post('sign-in/username', { username, password });
  const create = (email: string, username?: string) =>
    post(
      'admin/create-user',
      { email, password: PASSWORD, name: 'Test', data: username ? { username } : undefined },
      adminCookie,
    );
  const storedUsername = async (email: string) =>
    (await db.select({ username: user.username }).from(user).where(eq(user.email, email)))[0]
      ?.username;
  const code = async (res: Response) => ((await res.json()) as { code: string }).code;

  beforeAll(async () => {
    await auth.api.createUser({
      body: {
        email: ADMIN.email,
        password: PASSWORD,
        name: 'Admin',
        role: 'admin',
        data: { username: ADMIN.username },
      },
    });
    const res = await signIn(ADMIN.username);
    adminCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const created = await create(MEMBER.email, 'Some_Member');
    memberId = ((await created.json()) as { user: { id: string } }).user.id;
    await create(NO_USERNAME.email);
  });

  afterAll(async () => {
    await db.delete(user).where(like(user.email, 'username-%@example.com'));
  });

  test('createUser stores the username in lowercase, and none when it is left out', async () => {
    expect(await storedUsername(MEMBER.email)).toBe(MEMBER.username);
    expect(await storedUsername(NO_USERNAME.email)).toBeNull();
  });

  test.each(['some_member', 'Some_Member', 'SOME_MEMBER'])('accepts %s', async (username) => {
    const res = await signIn(username);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('better-auth.session_token=');
    expect(((await res.json()) as { user: { email: string } }).user.email).toBe(MEMBER.email);
  });

  test('a wrong password and an unknown username get the same answer', async () => {
    const wrongPassword = await signIn(MEMBER.username, 'wrong-password-123');
    const unknown = await signIn('nobody', 'wrong-password-123');
    expect(wrongPassword.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await unknown.text()).toBe(await wrongPassword.text());
  });

  test.each([MEMBER, NO_USERNAME])('email sign-in still works for $email', async ({ email }) => {
    expect((await post('sign-in/email', { email, password: PASSWORD })).status).toBe(200);
  });

  test.each([
    ['taken', 'SOME_member', 'USERNAME_IS_ALREADY_TAKEN'],
    ['too short', 'ab', 'USERNAME_TOO_SHORT'],
    ['too long', 'a'.repeat(31), 'USERNAME_TOO_LONG'],
    ['an email', 'me@example.com', 'INVALID_USERNAME'],
  ])('refuses a username that is %s, creating or updating', async (_, username, expected) => {
    const email = 'username-refused@example.com';
    const created = await create(email, username);
    expect(created.status).toBe(400);
    expect(await code(created)).toBe(expected);
    expect(await db.select().from(user).where(eq(user.email, email))).toEqual([]);

    const noUsernameId = (
      await db.select({ id: user.id }).from(user).where(eq(user.email, NO_USERNAME.email))
    )[0]?.id;
    const body = { userId: noUsernameId, data: { username } };
    const updated = await post('admin/update-user', body, adminCookie);
    expect(updated.status).toBe(400);
    expect(await code(updated)).toBe(expected);
    expect(await storedUsername(NO_USERNAME.email)).toBeNull();
  });

  // better-auth's duplicate check ignores a match on the signed-in user, so only
  // the unique index stops this one. UsersView words the message-less error.
  test("an admin can't give their own username to someone else", async () => {
    const body = { userId: memberId, data: { username: ADMIN.username } };
    const res = await post('admin/update-user', body, adminCookie);
    expect(res.ok).toBe(false);
    expect(await storedUsername(MEMBER.email)).toBe(MEMBER.username);
    expect(await storedUsername(ADMIN.email)).toBe(ADMIN.username);
  });

  test("doesn't tell anyone whether a username exists", async () => {
    const res = await post('is-username-available', { username: MEMBER.username });
    expect(res.status).toBe(404);
  });
});

describe('sign-in rate limit', () => {
  // Production-only limiter, so a fresh process (see the cookie tests above).
  test.each([
    ['email', { email: 'nobody@example.com' }],
    ['username', { username: 'nobody' }],
  ])('%s: keys on the socket, not on x-forwarded-for, without TRUST_PROXY', (method, login) => {
    const dir = mkdtempSync(join(tmpdir(), 'revbudget-auth-'));
    try {
      const proc = Bun.spawnSync([process.execPath, '-e', rotatingSignInScript(method, login)], {
        cwd: dir,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          TRUST_PROXY: 'false',
          BETTER_AUTH_URL: 'http://budget.lan',
          DASHBOARD_ORIGIN: 'http://budget.lan',
          DATABASE_URL: join(dir, 'auth.db'),
        },
      });
      expect(proc.exitCode).toBe(0);
      const statuses = JSON.parse(proc.stdout.toString().trim().split('\n').at(-1) ?? '');
      // 5 per minute on each sign-in path (lib/auth.ts customRules), per socket.
      expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 401]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
