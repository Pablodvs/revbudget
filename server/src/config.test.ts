import { describe, expect, test } from 'bun:test';
import { parseConfig } from './config';

const REQUIRED = {
  DATABASE_URL: './data/test.db',
  WEBHOOK_SECRET: 'w'.repeat(32),
  BETTER_AUTH_SECRET: 'b'.repeat(32),
};

describe('parseConfig', () => {
  test('blank optional values count as unset (Bun/docker env_file load `KEY=` as "")', () => {
    const cfg = parseConfig({
      ...REQUIRED,
      PORT: '',
      TELEGRAM_BOT_TOKEN: '',
      TELEGRAM_CHAT_ID: '',
      SMTP_URL: '',
      EMAIL_FROM: '',
      BETTER_AUTH_URL: '',
      BOOTSTRAP_ADMIN_EMAIL: '',
      BOOTSTRAP_ADMIN_PASSWORD: '',
      TRUST_PROXY: '',
      DASHBOARD_ORIGIN: '',
      TRUSTED_ORIGINS: '',
      NODE_ENV: '',
      APP_TIMEZONE: '',
      LOG_NOTIFICATION_TEXT: '',
      OLLAMA_ENABLED: '',
      OLLAMA_URL: '',
      OLLAMA_MODEL: '',
      OLLAMA_TIMEOUT_MS: '',
      DEMO_MODE: '',
    });
    expect(cfg.PORT).toBe(3000);
    expect(cfg.NODE_ENV).toBe('development');
    expect(cfg.APP_TIMEZONE).toBe('Europe/Madrid');
    expect(cfg.OLLAMA_ENABLED).toBe(true);
    expect(cfg.OLLAMA_URL).toBe('http://localhost:11434');
    expect(cfg.DEMO_MODE).toBe(false);
    expect(cfg.BOOTSTRAP_ADMIN_EMAIL).toBeUndefined();
    expect(cfg.telegram).toBeNull();
    expect(cfg.mail).toBeNull();
    expect(cfg.trustedOrigins).toEqual(['http://localhost:5173']);
  });

  test('Telegram is enabled only when token and chat id are both set', () => {
    const cfg = parseConfig({
      ...REQUIRED,
      TELEGRAM_BOT_TOKEN: '123456:test-token',
      TELEGRAM_CHAT_ID: '-100123',
    });
    expect(cfg.telegram).toEqual({ botToken: '123456:test-token', chatId: -100123 });

    expect(() => parseConfig({ ...REQUIRED, TELEGRAM_BOT_TOKEN: '123456:test-token' })).toThrow(
      /TELEGRAM_CHAT_ID: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID together/,
    );
    expect(() => parseConfig({ ...REQUIRED, TELEGRAM_CHAT_ID: '42' })).toThrow(
      /TELEGRAM_BOT_TOKEN: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID together/,
    );
  });

  test('mail is enabled only when SMTP_URL and EMAIL_FROM are both set', () => {
    const SMTP_URL = 'smtps://user:p%40ss@smtp.example.com:465';
    const EMAIL_FROM = 'RevBudget <no-reply@example.com>';
    expect(parseConfig({ ...REQUIRED, SMTP_URL, EMAIL_FROM }).mail).toEqual({
      smtpUrl: SMTP_URL,
      from: EMAIL_FROM,
    });

    expect(() => parseConfig({ ...REQUIRED, SMTP_URL })).toThrow(
      /EMAIL_FROM: set SMTP_URL and EMAIL_FROM together/,
    );
    expect(() => parseConfig({ ...REQUIRED, EMAIL_FROM })).toThrow(
      /SMTP_URL: set SMTP_URL and EMAIL_FROM together/,
    );
  });

  test.each([
    'https://smtp.example.com',
    'smtp.example.com:587',
    'smtp://user:hunter2/x@smtp.example.com',
    'smtp://user:1/hunter2@smtp.example.com',
    'smtp://user:1#hunter2@smtp.example.com',
    'smtp://user:hunter2@smtp.example.com?logger=true',
  ])('refuses SMTP_URL %s, without repeating it', (SMTP_URL) => {
    const parse = () => parseConfig({ ...REQUIRED, SMTP_URL, EMAIL_FROM: 'a@example.com' });
    expect(parse).toThrow(/SMTP_URL: must look like/);
    expect(parse).not.toThrow(/hunter2/);
  });

  test('EMAIL_FROM is an address, with or without a name', () => {
    const from = (EMAIL_FROM: string) =>
      parseConfig({ ...REQUIRED, SMTP_URL: 'smtp://localhost', EMAIL_FROM }).mail?.from;
    for (const v of ['a@example.com', 'Rev. Budget <a@example.com>', '"B, Inc" <a@example.com>']) {
      expect(from(v)).toBe(v);
    }
    for (const v of ['RevBudget', 'RevBudget <nope>', 'B, Inc <a@example.com>']) {
      expect(() => from(v)).toThrow(/EMAIL_FROM: must be an address/);
    }
  });

  test('booleans accept true/1 in any case, and nothing else', () => {
    for (const v of ['true', 'TRUE', 'True', '1']) {
      expect(parseConfig({ ...REQUIRED, TRUST_PROXY: v }).TRUST_PROXY).toBe(true);
      expect(parseConfig({ ...REQUIRED, DEMO_MODE: v }).DEMO_MODE).toBe(true);
    }
    for (const v of ['false', 'FALSE', '0', 'yes']) {
      expect(parseConfig({ ...REQUIRED, TRUST_PROXY: v }).TRUST_PROXY).toBe(false);
      expect(parseConfig({ ...REQUIRED, OLLAMA_ENABLED: v }).OLLAMA_ENABLED).toBe(false);
    }
  });

  test('DEMO_MODE refuses Telegram, even half-configured', () => {
    const telegram = { TELEGRAM_BOT_TOKEN: '123456:test-token', TELEGRAM_CHAT_ID: '-100123' };
    expect(() => parseConfig({ ...REQUIRED, ...telegram, DEMO_MODE: 'true' })).toThrow(
      /DEMO_MODE: leave TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID blank/,
    );
    expect(() =>
      parseConfig({ ...REQUIRED, TELEGRAM_CHAT_ID: '-100123', DEMO_MODE: 'true' }),
    ).toThrow(/DEMO_MODE: leave TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID blank/);
    expect(parseConfig({ ...REQUIRED, ...telegram, DEMO_MODE: 'false' }).telegram).not.toBeNull();
  });

  test('DEMO_MODE refuses mail, even half-configured', () => {
    const mail = { SMTP_URL: 'smtp://localhost', EMAIL_FROM: 'a@example.com' };
    for (const env of [mail, { SMTP_URL: mail.SMTP_URL }, { EMAIL_FROM: mail.EMAIL_FROM }]) {
      expect(() => parseConfig({ ...REQUIRED, ...env, DEMO_MODE: 'true' })).toThrow(
        /DEMO_MODE: leave SMTP_URL and EMAIL_FROM blank/,
      );
    }
    expect(parseConfig({ ...REQUIRED, ...mail, DEMO_MODE: 'false' }).mail).not.toBeNull();
  });

  test('DEMO_MODE turns Ollama off', () => {
    expect(parseConfig({ ...REQUIRED, OLLAMA_ENABLED: 'true' }).OLLAMA_ENABLED).toBe(true);
    const demo = parseConfig({ ...REQUIRED, OLLAMA_ENABLED: 'true', DEMO_MODE: 'true' });
    expect(demo.DEMO_MODE).toBe(true);
    expect(demo.OLLAMA_ENABLED).toBe(false);
  });

  test('rejects the .env.example placeholder secrets', () => {
    const placeholder = 'generate_with_openssl_rand_hex_32_min_32_chars';
    expect(() => parseConfig({ ...REQUIRED, WEBHOOK_SECRET: placeholder })).toThrow(
      /WEBHOOK_SECRET is still the \.env\.example placeholder/,
    );
    expect(() => parseConfig({ ...REQUIRED, BETTER_AUTH_SECRET: placeholder })).toThrow(
      /BETTER_AUTH_SECRET is still the \.env\.example placeholder/,
    );
  });

  test('a blank required secret is reported as missing', () => {
    expect(() => parseConfig({ ...REQUIRED, WEBHOOK_SECRET: '' })).toThrow(
      /WEBHOOK_SECRET: Required/,
    );
  });
});
