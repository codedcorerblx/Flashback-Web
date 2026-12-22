import { getSetting, setSetting, storageLimitBytes, usedBytes } from './db';
import { Auth } from './auth';
import { Env, clampStr, fail, json, normTags, readJson } from './util';

export interface ClipRow {
  id: string;
  title: string;
  game: string;
  tags: string;
  visibility: 'public' | 'unlisted' | 'private';
  status: 'uploading' | 'ready';
  size: number;
  duration_ms: number;
  width: number;
  height: number;
  mime: string;
  video_key: string;
  thumb_key: string | null;
  upload_id: string | null;
  created_at: number;
  uploaded_at: number | null;
  row_created_at: number;
  views: number;
}

export function toItem(r: ClipRow) {
  return {
    id: r.id,
    title: r.title,
    game: r.game,
    tags: r.tags ? r.tags.split(',') : [],
    visibility: r.visibility,
    status: r.status,
    size: r.size,
    durationMs: r.duration_ms,
    width: r.width,
    height: r.height,
    createdAt: r.created_at,
    uploadedAt: r.uploaded_at,
    views: r.views,
    hasThumb: !!r.thumb_key,
    url: `/c/${r.id}`,
  };
}

export async function getClip(env: Env, id: string): Promise<ClipRow | null> {
  return env.DB.prepare('SELECT * FROM clips WHERE id = ?').bind(id).first<ClipRow>();
}

/** Can this visitor see the clip? Private = owner only; unlisted/public = anyone with the link. */
export function canView(r: ClipRow, auth: Auth): boolean {
  if (r.status !== 'ready') return auth?.kind === 'owner';
  return r.visibility !== 'private' || auth?.kind === 'owner';
}

// ---------------------------------------------------------------- list / get / edit / delete

export async function listClips(env: Env, url: URL, auth: Auth): Promise<Response> {
  const q = url.searchParams;
  const owner = auth?.kind === 'owner';
  const mine = owner && q.get('mine') === '1';
  const where: string[] = ["status = 'ready'"];
  const params: unknown[] = [];
  if (!mine) where.push("visibility = 'public'");
  const game = clampStr(q.get('game'), 60);
  if (game) { where.push('game = ?'); params.push(game); }
  const tag = clampStr(q.get('tag'), 24);
  if (tag) { where.push("(',' || tags || ',') LIKE ? COLLATE NOCASE"); params.push(`%,${tag},%`); }
  const text = clampStr(q.get('q'), 60);
  if (text) { where.push('(title LIKE ? OR game LIKE ?)'); params.push(`%${text}%`, `%${text}%`); }
  const cursor = Number(q.get('cursor'));
  if (Number.isFinite(cursor) && cursor > 0) { where.push('created_at < ?'); params.push(cursor); }
  const limit = Math.min(Math.max(parseInt(q.get('limit') ?? '24', 10) || 24, 1), 60);

  const rows = await env.DB.prepare(`SELECT * FROM clips WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`)
    .bind(...params, limit + 1)
    .all<ClipRow>();
  const list = rows.results ?? [];
  const more = list.length > limit;
  const items = list.slice(0, limit).map(toItem);
  return json({ items, next: more ? items[items.length - 1].createdAt : null });
}

export async function listGames(env: Env): Promise<Response> {
  const rows = await env.DB.prepare(
    "SELECT game, COUNT(*) AS n FROM clips WHERE status = 'ready' AND visibility = 'public' AND game != '' GROUP BY game ORDER BY n DESC LIMIT 30",
  ).all<{ game: string; n: number }>();
  return json({ games: rows.results ?? [] });
}

export async function getOne(env: Env, id: string, auth: Auth): Promise<Response> {
  const r = await getClip(env, id);
  if (!r || !canView(r, auth)) return fail(404, 'Not found');
  return json(toItem(r));
}

export async function patchClip(env: Env, req: Request, id: string): Promise<Response> {
  const r = await getClip(env, id);
  if (!r) return fail(404, 'Not found');
  const b = await readJson<Record<string, unknown>>(req);
  if (!b) return fail(400, 'Bad JSON');
  const sets: string[] = [];
  const vals: unknown[] = [];
  if ('title' in b) { sets.push('title = ?'); vals.push(clampStr(b.title, 120) || 'Clip'); }
  if ('game' in b) { sets.push('game = ?'); vals.push(clampStr(b.game, 60)); }
  if ('tags' in b) { sets.push('tags = ?'); vals.push(normTags(b.tags).join(',')); }
  if ('visibility' in b) {
    if (!['public', 'unlisted', 'private'].includes(String(b.visibility))) return fail(400, 'Bad visibility');
    sets.push('visibility = ?'); vals.push(String(b.visibility));
  }
  if (!sets.length) return fail(400, 'Nothing to change');
  await env.DB.prepare(`UPDATE clips SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
  return json(toItem((await getClip(env, id)) as ClipRow));
}

export async function deleteClip(env: Env, id: string): Promise<Response> {
  const r = await getClip(env, id);
  if (!r) return fail(404, 'Not found');
  if (r.status === 'uploading' && r.upload_id) {
    try { await env.VIDEOS.resumeMultipartUpload(r.video_key, r.upload_id).abort(); } catch { /* already gone */ }
  }
  const keys = [r.video_key, r.thumb_key].filter((k): k is string => !!k);
  try { await env.VIDEOS.delete(keys); } catch { /* ignore */ }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM upload_parts WHERE clip_id = ?').bind(id),
    env.DB.prepare('DELETE FROM clips WHERE id = ?').bind(id),
  ]);
  return json({ ok: true });
}

// ---------------------------------------------------------------- stats / profile

export async function stats(env: Env, auth: Auth): Promise<Response> {
  const pub = await env.DB.prepare("SELECT COUNT(*) AS clips, COALESCE(SUM(views), 0) AS views FROM clips WHERE status = 'ready' AND visibility = 'public'")
    .first<{ clips: number; views: number }>();
  const out: Record<string, unknown> = { publicClips: pub?.clips ?? 0, publicViews: pub?.views ?? 0 };
  if (auth?.kind === 'owner') {
    const all = await env.DB.prepare("SELECT COUNT(*) AS n FROM clips WHERE status = 'ready'").first<{ n: number }>();
    out.totalClips = all?.n ?? 0;
    out.usedBytes = await usedBytes(env);
    out.limitBytes = storageLimitBytes(env);
  }
  return json(out);
}

export async function getProfile(env: Env): Promise<Response> {
  return json({
    name: (await getSetting(env, 'profile_name')) ?? env.SITE_NAME ?? 'My Flashback clips',
    bio: (await getSetting(env, 'profile_bio')) ?? '',
    defaultVisibility: (await getSetting(env, 'default_visibility')) ?? 'unlisted',
  });
}

export async function putProfile(env: Env, req: Request): Promise<Response> {
  const b = await readJson<Record<string, unknown>>(req);
  if (!b) return fail(400, 'Bad JSON');
  if ('name' in b) await setSetting(env, 'profile_name', clampStr(b.name, 60) || (env.SITE_NAME ?? 'My Flashback clips'));
  if ('bio' in b) await setSetting(env, 'profile_bio', clampStr(b.bio, 400));
  if ('defaultVisibility' in b) {
    if (!['public', 'unlisted', 'private'].includes(String(b.defaultVisibility))) return fail(400, 'Bad visibility');
    await setSetting(env, 'default_visibility', String(b.defaultVisibility));
  }
  return getProfile(env);
}
