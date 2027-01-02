import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from '../app';
import { db } from '../db';
import { session, verification } from '../db/schema';
import { stopRateLimitSweeper } from '../middleware/rate-limit';
import { mailer } from '../services/mail';
import { ensureMigrated, truncateAuth } from '../test/db';
import { auth } from './auth';

if (!mailer) throw new Error('test/setup.ts configures mail');
const sendMail = spyOn(mailer, 'sendMail');

const EMAIL = 'reset@example.com';
const PASSWORD = 'old-password-123';
const NEW_PASSWORD = 'new-password-456';

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(`/api/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173', ...headers },
    body: JSON.stringify(body),
  });
const signIn = (password: string) => post('sign-in/email', { email: EMAIL, password });
const reset = (token: string, newPassword = NEW_PASSWORD) =>
  post('reset-password', { token, newPassword });

// Asks for a link and returns the one in the email.
async function requestLink(headers?: Record<string, string>, body = {}): Promise<URL> {
  expect((await post('request-password-reset', { email: EMAIL, ...body }, headers)).status).toBe(
    200,
  );
  const text = String(sendMail.mock.lastCall?.[0]?.text);
  return new URL(text.match(/^http\S+$/m)?.[0] ?? '');
}
const tokenOf = (link: URL) => new URLSearchParams(link.hash.slice(1)).get('token') ?? '';

beforeAll(() => {
  ensureMigrated();
});

beforeEach(async () => {
  await truncateAuth();
  await auth.api.createUser({ body: { email: EMAIL, password: PASSWORD, name: 'Reset' } });
  sendMail.mockReset();
  sendMail.mockResolvedValue({} as never);
});

afterAll(async () => {
  await truncateAuth();
  stopRateLimitSweeper();
  mock.restore();
});

describe('password reset', () => {
  test('the emailed link changes the password once and ends earlier sessions', async () => {
    const before = await signIn(PASSWORD);
    const cookie = { Cookie: before.headers.get('set-cookie')?.split(';')[0] ?? '' };

    const link = await requestLink();
    expect(sendMail.mock.lastCall?.[0]).toMatchObject({
      from: 'RevBudget <no-reply@example.com>',
      to: EMAIL,
    });
    expect(link.origin + link.pathname + link.search).toBe('http://localhost:5173/reset-password');

    expect((await reset(tokenOf(link))).status).toBe(200);
    expect(await db.select().from(session)).toEqual([]);
    const after = await app.request('/api/auth/get-session', { headers: cookie });
    expect(await after.json()).toBeNull();
    expect((await signIn(PASSWORD)).status).toBe(401);
    expect((await signIn(NEW_PASSWORD)).status).toBe(200);

    const again = await reset(tokenOf(link), 'another-password-789');
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ code: 'INVALID_TOKEN' });
    expect((await signIn(NEW_PASSWORD)).status).toBe(200);
  });

  test('an expired link is refused', async () => {
    const link = await requestLink();
    const [row] = await db.select().from(verification);
    // The email promises an hour.
    expect(Math.round(((row?.expiresAt.getTime() ?? 0) - Date.now()) / 60_000)).toBe(60);
    await db.update(verification).set({ expiresAt: new Date(Date.now() - 1000) });

    const res = await reset(tokenOf(link));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'INVALID_TOKEN' });
    expect((await signIn(PASSWORD)).status).toBe(200);
  });

  test('a short password is refused and leaves the link usable', async () => {
    const link = await requestLink();
    const res = await reset(tokenOf(link), 'short-12345');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'PASSWORD_TOO_SHORT' });
    expect((await signIn(PASSWORD)).status).toBe(200);
    expect((await reset(tokenOf(link))).status).toBe(200);
  });

  test('the request cannot change where the link points', async () => {
    const link = await requestLink(
      { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example' },
      { redirectTo: 'https://evil.example/' },
    );
    expect(link.href).toMatch(/^http:\/\/localhost:5173\/reset-password#token=\w+$/);
  });

  test('the database holds no usable token', async () => {
    const token = tokenOf(await requestLink());
    expect(token.length).toBeGreaterThanOrEqual(24);
    const rows = await db.select().from(verification);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
    // Neither does the stored value work as a token.
    expect((await reset(rows[0]?.identifier ?? '')).status).toBe(400);
  });
});

describe('what the response and the logs give away', () => {
  const logs = (['log', 'warn', 'error'] as const).map((level) => spyOn(console, level));
  const logged = () => logs.flatMap((l) => l.mock.calls).join('\n');

  beforeEach(() => {
    for (const l of logs) l.mockReset().mockImplementation(() => {});
  });
  afterEach(() => {
    for (const l of logs) l.mockReset();
  });
  afterAll(() => {
    for (const l of logs) l.mockRestore();
  });

  const refusal = Object.assign(new Error(`RCPT TO failed: 550 5.1.1 <${EMAIL}> unknown`), {
    code: 'EENVELOPE',
    command: 'RCPT TO',
    responseCode: 550,
    response: `550 5.1.1 <${EMAIL}> unknown`,
  });
  test.each([
    ['works', () => Promise.resolve({} as never), 'password_reset_sent'],
    ['hangs', () => new Promise<never>(() => {}), ''],
    [
      'refuses the message',
      () => Promise.reject(refusal),
      'password_reset_failed {"code":"EENVELOPE","command":"RCPT TO","responseCode":550}',
    ],
    [
      'throws',
      () => {
        throw refusal;
      },
      'password_reset_failed',
    ],
  ])('same answer for known and unknown emails when the mail server %s', async (_, send, event) => {
    sendMail.mockImplementation(send);
    const answers = [];
    for (const email of [EMAIL, 'nobody@example.com']) {
      const res = await post('request-password-reset', { email });
      answers.push({ status: res.status, body: await res.text() });
    }
    expect(answers[0]?.status).toBe(200);
    expect(answers[1]).toEqual(answers[0] as (typeof answers)[0]);
    expect(sendMail).toHaveBeenCalledTimes(1);

    const text = String(sendMail.mock.lastCall?.[0]?.text);
    const token = text.match(/#token=(\w+)/)?.[1] ?? 'no token';
    expect(text).toContain(token);
    expect(logged()).toContain(event);
    expect(logged()).not.toContain(token);
    expect(logged()).not.toContain('/reset-password');
    expect(logged()).not.toContain(EMAIL);
  });
});

// Config, the mailer and the production-only rate limiter are read once at
// import, so the rest needs a fresh process. Returns the last line it prints,
// parsed, and everything it printed.
function inFreshProcess(script: string, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'revbudget-reset-'));
  try {
    const proc = Bun.spawnSync([process.execPath, '-e', script], {
      cwd: dir,
      env: { ...process.env, DATABASE_URL: join(dir, 'auth.db'), ...env },
    });
    const output = proc.stdout.toString() + proc.stderr.toString();
    expect(proc.exitCode).toBe(0);
    return { result: JSON.parse(proc.stdout.toString().trim().split('\n').at(-1) ?? ''), output };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const src = (path: string) => JSON.stringify(join(import.meta.dir, '..', path));
const requestScript = (times: number) => `
  const { runMigrations } = await import(${src('db/migrate.ts')});
  const { db } = await import(${src('db/index.ts')});
  runMigrations(db);
  const { app } = await import(${src('app.ts')});
  const answers = [];
  for (let i = 0; i < ${times}; i++) {
    const res = await app.request('http://budget.lan/api/auth/request-password-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://budget.lan' },
      body: JSON.stringify({ email: 'nobody@example.com' }),
    });
    answers.push([res.status, (await res.json()).code]);
  }
  const meta = await (await app.request('/api/meta')).json();
  console.log(JSON.stringify({ answers, passwordReset: meta.passwordReset }));
  process.exit(0);
`;
const LAN = { BETTER_AUTH_URL: 'http://budget.lan', DASHBOARD_ORIGIN: 'http://budget.lan' };

test('the 4th request in a minute from one client is refused', () => {
  const { result } = inFreshProcess(requestScript(4), { ...LAN, NODE_ENV: 'production' });
  expect(result.answers.map(([status]: [number]) => status)).toEqual([200, 200, 200, 429]);
});

test('without SMTP_URL and EMAIL_FROM the feature is off', () => {
  const off = { ...LAN, SMTP_URL: '', EMAIL_FROM: '' };
  expect(inFreshProcess(requestScript(1), off).result).toEqual({
    answers: [[400, 'RESET_PASSWORD_DISABLED']],
    passwordReset: false,
  });
});

// A mail server without STARTTLS, which accepts everything. Prints the commands
// it got from one password reset email.
const plaintextServerScript = (host: string) => `
  const commands = [];
  let inData = false;
  const server = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open: (s) => void s.write('220 test ESMTP\\r\\n'),
      data(s, chunk) {
        for (const line of chunk.toString().split('\\r\\n').filter(Boolean)) {
          if (inData) {
            if (line !== '.') continue;
            inData = false;
            s.write('250 ok\\r\\n');
            continue;
          }
          const command = line.split(' ')[0];
          commands.push(command);
          if (command === 'DATA') inData = true;
          s.write({
            EHLO: '250-test\\r\\n250 AUTH PLAIN\\r\\n',
            STARTTLS: '502 not here\\r\\n',
            AUTH: '235 ok\\r\\n',
            DATA: '354 go on\\r\\n',
          }[command] ?? '250 ok\\r\\n');
        }
      },
    },
  });
  process.env.SMTP_URL = 'smtp://mail-user:mail-pass@${host}:' + server.port;
  const { sendPasswordReset } = await import(${src('services/mail.ts')});
  await sendPasswordReset('${EMAIL}', 'the-token');
  console.log(JSON.stringify(commands));
  process.exit(0);
`;

// 0.0.0.0 reaches this machine too, but isn't a loopback address to mail.ts, so
// it stands in for a remote server.
test.each([
  ['127.0.0.1', 'password_reset_sent', ['EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA']],
  ['0.0.0.0', 'password_reset_failed {"code":"ETLS"', ['EHLO', 'STARTTLS']],
])('without TLS, a mail server on %s: %s', (host, event, commands) => {
  const { result, output } = inFreshProcess(plaintextServerScript(host), {});
  expect(result.slice(0, commands.length)).toEqual(commands);
  expect(result.includes('AUTH')).toBe(commands.includes('AUTH'));
  expect(output).toContain(event);
  for (const secret of ['the-token', EMAIL, 'mail-user', 'mail-pass']) {
    expect(output).not.toContain(secret);
  }
});
