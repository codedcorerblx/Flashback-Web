import { getSetting, storageLimitBytes, usedBytes } from './db';
import { ClipRow, getClip, toItem } from './clips';
import { Env, clampStr, fail, json, normTags, randomId, readJson } from './util';

/** R2 needs every part except the last to be the same size (and at least 5 MiB). */
export const PART_SIZE = 8 * 1024 * 1024;
const MAX_FILE = 4 * 1024 * 1024 * 1024;

interface CreateBody {
  clientKey?: string;
  title?: string;
  game?: string;
  tags?: string[];
  durationMs?: number;
  width?: number;
  height?: number;
  size?: number;
  mime?: string;
  createdAt?: number;
  visibility?: string;
}

const partCount = (size: number) => Math.max(1, Math.ceil(size / PART_SIZE));

async function partsOf(env: Env, id: string) {
  const r = await env.DB.prepare('SELECT part, etag, size FROM upload_parts WHERE clip_id = ? ORDER BY part').bind(id).all<{ part: number; etag: string; size: number }>();
  return r.results ?? [];
}

function resumeInfo(row: ClipRow, parts: { part: number; size: number }[]) {
  return {
    id: row.id,
    status: row.status,
    uploadId: row.upload_id,
    partSize: PART_SIZE,
    partCount: partCount(row.size),
    parts: parts.map((p) => ({ part: p.part, size: p.size })),
  };
}

/** Start (or resume) an upload. Sending the same clientKey again never creates a duplicate. */
export async function createUpload(env: Env, req: Request): Promise<Response> {
  const b = await readJson<CreateBody>(req);
  if (!b) return fail(400, 'Bad JSON');
  const size = Math.floor(Number(b.size));
  if (!Number.isFinite(size) || size <= 0) return fail(400, 'Missing file size');
  if (size > MAX_FILE) return fail(413, 'File is too large (max 4 GB)');
  const mime = clampStr(b.mime, 40).toLowerCase() || 'video/mp4';
  if (mime !== 'video/mp4') return fail(415, 'Only MP4 (H.264) uploads are supported so every browser can play them');
  const clientKey = clampStr(b.clientKey, 120);

  if (clientKey) {
    const existing = await env.DB.prepare('SELECT * FROM clips WHERE client_key = ?').bind(clientKey).first<ClipRow>();
    if (existing) {
      if (existing.status === 'ready') return json({ id: existing.id, status: 'ready', url: `/c/${existing.id}` });
      return json(resumeInfo(existing, await partsOf(env, existing.id)));
    }
  }

  const limit = storageLimitBytes(env);
  const used = await usedBytes(env);
  if (used + size > limit) return fail(507, 'Your site is out of storage space', { usedBytes: used, limitBytes: limit });

  const id = randomId(10);
  const key = `v/${id}.mp4`;
  const mpu = await env.VIDEOS.createMultipartUpload(key, { httpMetadata: { contentType: 'video/mp4' } });
  const vis = ['public', 'unlisted', 'private'].includes(String(b.visibility))
    ? String(b.visibility)
    : (await getSetting(env, 'default_visibility')) ?? 'unlisted';
  const created = Number.isFinite(Number(b.createdAt)) && Number(b.createdAt) > 0 ? Math.floor(Number(b.createdAt)) : Date.now();

  await env.DB.prepare(
    `INSERT INTO clips (id, client_key, title, game, tags, visibility, status, size, duration_ms, width, height, mime, video_key, upload_id, created_at, row_created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?, 'video/mp4', ?, ?, ?, ?)`,
  )
    .bind(
      id, clientKey || null, clampStr(b.title, 120) || 'Clip', clampStr(b.game, 60), normTags(b.tags).join(','), vis,
      size, Math.max(0, Math.floor(Number(b.durationMs) || 0)), Math.max(0, Math.floor(Number(b.width) || 0)),
      Math.max(0, Math.floor(Number(b.height) || 0)), key, mpu.uploadId, created, Date.now(),
    )
    .run();
  const row = (await getClip(env, id)) as ClipRow;
  return json(resumeInfo(row, []), 201);
}

export async function uploadStatus(env: Env, id: string): Promise<Response> {
  const row = await getClip(env, id);
  if (!row) return fail(404, 'Not found');
  return json(resumeInfo(row, await partsOf(env, id)));
}

export async function putPart(env: Env, req: Request, id: string, n: number): Promise<Response> {
  const row = await getClip(env, id);
  if (!row || row.status !== 'uploading' || !row.upload_id) return fail(404, 'No such upload in progress');
  const total = partCount(row.size);
  if (!Number.isInteger(n) || n < 1 || n > total) return fail(400, 'Bad part number');
  const len = Number(req.headers.get('content-length'));
  if (!req.body || !Number.isFinite(len) || len <= 0) return fail(411, 'Content-Length required');
  const expected = n < total ? PART_SIZE : row.size - (total - 1) * PART_SIZE;
  if (len !== expected) return fail(400, `Part ${n} must be exactly ${expected} bytes`, { expected, got: len });

  const mpu = env.VIDEOS.resumeMultipartUpload(row.video_key, row.upload_id);
  const part = await mpu.uploadPart(n, req.body);
  await env.DB.prepare('INSERT OR REPLACE INTO upload_parts (clip_id, part, etag, size) VALUES (?, ?, ?, ?)').bind(id, n, part.etag, len).run();
  return json({ part: n, size: len });
}

export async function putThumb(env: Env, req: Request, id: string): Promise<Response> {
  const row = await getClip(env, id);
  if (!row) return fail(404, 'Not found');
  const len = Number(req.headers.get('content-length'));
  if (!req.body || !Number.isFinite(len) || len <= 0) return fail(411, 'Content-Length required');
  if (len > 2 * 1024 * 1024) return fail(413, 'Thumbnail too large (max 2 MB)');
  const type = (req.headers.get('content-type') ?? 'image/jpeg').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) return fail(415, 'Thumbnail must be JPEG, PNG or WebP');
  const key = `t/${id}`;
  await env.VIDEOS.put(key, req.body, { httpMetadata: { contentType: type } });
  await env.DB.prepare('UPDATE clips SET thumb_key = ? WHERE id = ?').bind(key, id).run();
  return json({ ok: true });
}

export async function completeUpload(env: Env, id: string): Promise<Response> {
  const row = await getClip(env, id);
  if (!row) return fail(404, 'Not found');
  if (row.status === 'ready') return json({ ...toItem(row), ok: true });
  if (!row.upload_id) return fail(409, 'Upload was not started');

  const parts = await partsOf(env, id);
  const total = partCount(row.size);
  const have = new Set(parts.map((p) => p.part));
  const missing: number[] = [];
  for (let i = 1; i <= total; i++) if (!have.has(i)) missing.push(i);
  if (missing.length) return fail(409, 'Some parts are missing', { missing });

  const mpu = env.VIDEOS.resumeMultipartUpload(row.video_key, row.upload_id);
  const obj = await mpu.complete(parts.map((p) => ({ partNumber: p.part, etag: p.etag })));
  await env.DB.batch([
    env.DB.prepare("UPDATE clips SET status = 'ready', size = ?, uploaded_at = ?, upload_id = NULL WHERE id = ?").bind(obj.size, Date.now(), id),
    env.DB.prepare('DELETE FROM upload_parts WHERE clip_id = ?').bind(id),
  ]);
  return json({ ...toItem((await getClip(env, id)) as ClipRow), ok: true });
}

export async function abortUpload(env: Env, id: string): Promise<Response> {
  const row = await getClip(env, id);
  if (!row) return json({ ok: true });
  if (row.status === 'ready') return fail(409, 'Already uploaded');
  if (row.upload_id) {
    try { await env.VIDEOS.resumeMultipartUpload(row.video_key, row.upload_id).abort(); } catch { /* already gone */ }
  }
  try { if (row.thumb_key) await env.VIDEOS.delete(row.thumb_key); } catch { /* ignore */ }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM upload_parts WHERE clip_id = ?').bind(id),
    env.DB.prepare('DELETE FROM clips WHERE id = ?').bind(id),
  ]);
  return json({ ok: true });
}

/** Daily cleanup: drop uploads that were started and abandoned more than 2 days ago. */
export async function cleanupStale(env: Env): Promise<void> {
  const old = await env.DB.prepare("SELECT id FROM clips WHERE status = 'uploading' AND row_created_at < ?")
    .bind(Date.now() - 2 * 86_400_000)
    .all<{ id: string }>();
  for (const r of old.results ?? []) await abortUpload(env, r.id);
  await env.DB.prepare('DELETE FROM pair_codes WHERE expires_at < ?').bind(Date.now()).run();
}
