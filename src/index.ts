import { Auth, authenticate, clearSessionCookie, csrfOk, makeSessionCookie, recordAttempt, tooManyAttempts } from './auth';
import {
  canView, deleteClip, getClip, getOne, getProfile, listClips, listGames, patchClip, putProfile, stats,
} from './clips';
import { abortUpload, cleanupStale, completeUpload, createUpload, putPart, putThumb, uploadStatus } from './uploads';
import { serveObject, watchPage } from './pages';
import { Env, clampStr, fail, json, pairCode, randomId, randomToken, readJson, safeEqual, sha256Hex } from './util';

const ownerOrDevice = (a: Auth) => a !== null;
const ownerOnly = (a: Auth) => a?.kind === 'owner';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p.startsWith('/api/')) return await api(req, env, url, p);
      if (p.startsWith('/v/') || p.startsWith('/t/') || p.startsWith('/c/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'Method not allowed');
        const id = p.slice(3).split('/')[0];
        const auth = await authenticate(env, req);
        if (p.startsWith('/c/')) return await watchPage(env, req, url, id, auth);
        const r = await getClip(env, id);
        if (!r || !canView(r, auth)) return fail(404, 'Not found');
        const cache = r.visibility === 'private' ? 'private, no-store' : 'public, max-age=86400';
        if (p.startsWith('/v/')) return await serveObject(env, req, r.video_key, 'video/mp4', cache, `${r.title}.mp4`);
        if (!r.thumb_key) return fail(404, 'No thumbnail');
        return await serveObject(env, req, r.thumb_key, 'image/jpeg', cache);
      }
      return await env.ASSETS.fetch(req);
    } catch (e) {
      console.error('unhandled', e);
      return fail(500, 'Something went wrong');
    }
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(cleanupStale(env));
  },
};

async function api(req: Request, env: Env, url: URL, p: string): Promise<Response> {
  const m = req.method;
  const auth = await authenticate(env, req);
  if (!csrfOk(req, auth)) return fail(403, 'Missing x-fb header');
  const ip = req.headers.get('cf-connecting-ip') ?? 'local';
  let x: RegExpMatchArray | null;

  // ---- public
  if (p === '/api/health' && m === 'GET') return json({ ok: true, configured: !!env.OWNER_PASSPHRASE });
  if (p === '/api/me' && m === 'GET') return json({ owner: auth?.kind === 'owner', configured: !!env.OWNER_PASSPHRASE });
  if (p === '/api/profile' && m === 'GET') return getProfile(env);
  if (p === '/api/stats' && m === 'GET') return stats(env, auth);
  if (p === '/api/games' && m === 'GET') return listGames(env);
  if (p === '/api/clips' && m === 'GET') return listClips(env, url, auth);
  if ((x = p.match(/^\/api\/clips\/([\w-]+)$/)) && m === 'GET') return getOne(env, x[1], auth);

  // ---- sign in / out
  if (p === '/api/login' && m === 'POST') {
    if (!env.OWNER_PASSPHRASE) return fail(503, 'No OWNER_PASSPHRASE is set for this site yet');
    if (await tooManyAttempts(env, ip, 'login')) return fail(429, 'Too many attempts. Try again in a few minutes.');
    const b = await readJson<{ passphrase?: string }>(req);
    if (!b || typeof b.passphrase !== 'string' || !(await safeEqual(b.passphrase, env.OWNER_PASSPHRASE))) {
      await recordAttempt(env, ip, 'login');
      return fail(401, 'Wrong passphrase');
    }
    return json({ ok: true }, 200, { 'set-cookie': await makeSessionCookie(env, url) });
  }
  if (p === '/api/logout' && m === 'POST') return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });

  // ---- pairing: the phone claims a one-time code and gets its own revocable token
  if (p === '/api/pair/claim' && m === 'POST') {
    if (await tooManyAttempts(env, ip, 'pair', 10)) return fail(429, 'Too many attempts. Try again in a few minutes.');
    const b = await readJson<{ code?: string; name?: string }>(req);
    const code = clampStr(b?.code, 16).toUpperCase();
    const row = code ? await env.DB.prepare('SELECT code FROM pair_codes WHERE code = ? AND expires_at > ?').bind(code, Date.now()).first() : null;
    if (!row) { await recordAttempt(env, ip, 'pair'); return fail(400, 'That code is wrong or has expired'); }
    await env.DB.prepare('DELETE FROM pair_codes WHERE code = ?').bind(code).run();
    const token = 'fbd_' + randomToken(32);
    const id = randomId(8);
    await env.DB.prepare('INSERT INTO devices (id, name, token_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?)')
      .bind(id, clampStr(b?.name, 60) || 'Phone', await sha256Hex(token), Date.now(), Date.now())
      .run();
    const prof = await (await getProfile(env)).json<{ name: string }>();
    return json({ ok: true, token, deviceId: id, site: url.origin, siteName: prof.name });
  }

  // ---- phone check: does my token still work?
  if (p === '/api/device' && m === 'GET') {
    if (auth?.kind !== 'device') return fail(401, 'Not signed in');
    return json({ ok: true, usedBytes: (await (await stats(env, { kind: 'owner' })).json<{ usedBytes: number }>()).usedBytes });
  }

  // ---- uploads (phone token or owner)
  if (p === '/api/uploads' && m === 'POST') return ownerOrDevice(auth) ? createUpload(env, req) : fail(401, 'Sign in first');
  if ((x = p.match(/^\/api\/uploads\/([\w-]+)(?:\/(parts\/(\d+)|thumb|complete))?$/))) {
    if (!ownerOrDevice(auth)) return fail(401, 'Sign in first');
    const [, id, sub, partNo] = x;
    if (!sub && m === 'GET') return uploadStatus(env, id);
    if (!sub && m === 'DELETE') return abortUpload(env, id);
    if (sub?.startsWith('parts/') && m === 'PUT') return putPart(env, req, id, Number(partNo));
    if (sub === 'thumb' && m === 'PUT') return putThumb(env, req, id);
    if (sub === 'complete' && m === 'POST') return completeUpload(env, id);
    return fail(405, 'Method not allowed');
  }

  // ---- owner only
  if (!ownerOnly(auth)) return fail(auth ? 403 : 401, 'Owner sign-in required');
  if (p === '/api/pair/start' && m === 'POST') {
    await env.DB.prepare('DELETE FROM pair_codes WHERE expires_at < ?').bind(Date.now()).run();
    const code = pairCode(8);
    const expiresAt = Date.now() + 10 * 60_000;
    await env.DB.prepare('INSERT INTO pair_codes (code, expires_at) VALUES (?, ?)').bind(code, expiresAt).run();
    return json({ code, expiresAt, link: `flashback://pair?site=${encodeURIComponent(url.origin)}&code=${code}` });
  }
  if (p === '/api/devices' && m === 'GET') {
    const r = await env.DB.prepare('SELECT id, name, created_at AS createdAt, last_seen AS lastSeen FROM devices ORDER BY created_at DESC').all();
    return json({ devices: r.results ?? [] });
  }
  if ((x = p.match(/^\/api\/devices\/([\w-]+)$/)) && m === 'DELETE') {
    await env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(x[1]).run();
    return json({ ok: true });
  }
  if (p === '/api/profile' && m === 'PUT') return putProfile(env, req);
  if ((x = p.match(/^\/api\/clips\/([\w-]+)$/))) {
    if (m === 'PATCH') return patchClip(env, req, x[1]);
    if (m === 'DELETE') return deleteClip(env, x[1]);
  }
  return fail(404, 'Not found');
}
