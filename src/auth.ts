import { getSetting } from './db';
import { Env, hmac, randomToken, safeEqual, sha256Hex } from './util';

const COOKIE = 'fb_session';
const SESSION_DAYS = 30;

/** Random signing key, created on first use and kept in the database (so there's nothing extra to configure). */
async function sessionSecret(env: Env): Promise<string> {
  let s = await getSetting(env, 'session_secret');
  if (!s) {
    await env.DB.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').bind('session_secret', randomToken(32)).run();
    s = await getSetting(env, 'session_secret');
  }
  return s as string;
}

export async function makeSessionCookie(env: Env, url: URL): Promise<string> {
  const exp = Date.now() + SESSION_DAYS * 86_400_000;
  const sig = await hmac(await sessionSecret(env), String(exp));
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${exp}.${sig}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}

export function clearSessionCookie(): string {
  return `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get('cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

async function validSession(env: Env, req: Request): Promise<boolean> {
  const c = readCookie(req, COOKIE);
  if (!c) return false;
  const [exp, sig] = c.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, await hmac(await sessionSecret(env), exp));
}

export type Auth = { kind: 'owner' } | { kind: 'device'; id: string } | null;

/** Browser = signed cookie, phone app = "Authorization: Bearer <device token>". */
export async function authenticate(env: Env, req: Request): Promise<Auth> {
  const h = req.headers.get('authorization');
  if (h && h.startsWith('Bearer ')) {
    const hash = await sha256Hex(h.slice(7).trim());
    const d = await env.DB.prepare('SELECT id, last_seen FROM devices WHERE token_hash = ?').bind(hash).first<{ id: string; last_seen: number }>();
    if (!d) return null;
    if (Date.now() - d.last_seen > 300_000) {
      await env.DB.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').bind(Date.now(), d.id).run();
    }
    return { kind: 'device', id: d.id };
  }
  return (await validSession(env, req)) ? { kind: 'owner' } : null;
}

/** Cookie-authenticated writes must carry a custom header, which other websites can't add (CSRF protection). */
export function csrfOk(req: Request, auth: Auth): boolean {
  if (!auth || auth.kind !== 'owner') return true;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  return req.headers.get('x-fb') === '1';
}

export async function tooManyAttempts(env: Env, ip: string, kind: string, limit = 8, windowMs = 15 * 60_000): Promise<boolean> {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND kind = ? AND at > ?')
    .bind(ip, kind, Date.now() - windowMs)
    .first<{ n: number }>();
  return (r?.n ?? 0) >= limit;
}

export async function recordAttempt(env: Env, ip: string, kind: string): Promise<void> {
  await env.DB.prepare('INSERT INTO login_attempts (ip, kind, at) VALUES (?, ?, ?)').bind(ip, kind, Date.now()).run();
  await env.DB.prepare('DELETE FROM login_attempts WHERE at < ?').bind(Date.now() - 86_400_000).run();
}
