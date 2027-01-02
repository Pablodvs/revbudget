import { type NodemailerError, createTransport } from 'nodemailer';
import { config } from '../config';
import { log } from '../lib/log';

const isLoopback = (host: string) => /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(host);

// Only exists when mail is configured; lib/auth.ts leaves password reset off
// otherwise.
export const mailer =
  config.mail &&
  createTransport({
    url: config.mail.smtpUrl,
    // Without this, nodemailer sends the login and the message in the clear when
    // an smtp:// server doesn't offer STARTTLS, or something in between hides it.
    requireTLS: !isLoopback(new URL(config.mail.smtpUrl).hostname),
    // The defaults (2 and 10 minutes) would keep a send to a dead server around.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

// The dashboard reads the token from the fragment, which browsers keep to
// themselves: it reaches no server or proxy log. The origin comes from config
// only, never from the request.
function resetLink(token: string): string {
  const url = new URL('/reset-password', config.DASHBOARD_ORIGIN ?? config.BETTER_AUTH_URL);
  url.hash = new URLSearchParams({ token }).toString();
  return url.href;
}

// Never rejects: callers don't wait for it.
export async function sendPasswordReset(to: string, token: string): Promise<void> {
  try {
    // Plain text only: providers that track clicks rewrite the links in HTML,
    // and would record the token.
    await mailer?.sendMail({
      from: config.mail?.from,
      to,
      subject: 'Reset your RevBudget password',
      text: [
        'Someone asked to reset the password of your RevBudget account.',
        'To choose a new one, open this link within 1 hour. It works once:',
        resetLink(token),
        "If it wasn't you, ignore this email: your password hasn't changed.",
      ].join('\n\n'),
    });
    log.info('mail', 'password_reset_sent');
  } catch (err) {
    // Codes only: nodemailer's messages quote the server, which quotes the
    // recipient. originalCode is the system's, such as ECONNREFUSED.
    const { code, originalCode, command, responseCode } = err as Partial<NodemailerError>;
    log.error('mail', 'password_reset_failed', { code, originalCode, command, responseCode });
  }
}
