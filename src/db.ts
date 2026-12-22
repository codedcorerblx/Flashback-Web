import type { Env } from './util';

export async function getSetting(env: Env, key: string): Promise<string | null> {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return r ? r.value : null;
}

export async function setSetting(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, value)
    .run();
}

export function storageLimitBytes(env: Env): number {
  const gb = parseFloat(env.STORAGE_LIMIT_GB ?? '9');
  return Math.floor((Number.isFinite(gb) && gb > 0 ? gb : 9) * 1024 * 1024 * 1024);
}

export async function usedBytes(env: Env): Promise<number> {
  const r = await env.DB.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM clips').first<{ n: number }>();
  return r?.n ?? 0;
}
