import { Auth } from './auth';
import { ClipRow, canView, getClip } from './clips';
import { getSetting } from './db';
import { Env, esc, fail } from './util';

const BOT = /bot|crawl|spider|preview|discord|telegram|whatsapp|slack|facebook|twitter|embed/i;

function fmtDur(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Server-rendered clip page, so links unfurl nicely in Discord, Telegram, etc. */
export async function watchPage(env: Env, req: Request, url: URL, id: string, auth: Auth): Promise<Response> {
  const r: ClipRow | null = await getClip(env, id);
  if (!r || !canView(r, auth)) {
    return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><main class="center"><h1>Clip not found</h1><p>It may have been deleted or made private.</p><p><a href="/">Back home</a></p></main>', {
      status: 404,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }
  if (auth?.kind !== 'owner' && req.method === 'GET' && !BOT.test(req.headers.get('user-agent') ?? '')) {
    await env.DB.prepare('UPDATE clips SET views = views + 1 WHERE id = ?').bind(id).run();
    r.views += 1;
  }
  const origin = url.origin;
  const site = (await getSetting(env, 'profile_name')) ?? env.SITE_NAME ?? 'My Flashback clips';
  const title = esc(r.title);
  const desc = esc([r.game, fmtDur(r.duration_ms), `${r.views} view${r.views === 1 ? '' : 's'}`].filter(Boolean).join(' · '));
  const video = `${origin}/v/${r.id}`;
  const thumb = r.thumb_key ? `${origin}/t/${r.id}` : '';
  const indexable = r.visibility === 'public' ? '' : '<meta name="robots" content="noindex">';
  const tags = r.tags ? r.tags.split(',').map((t) => `<span class="tag">#${esc(t)}</span>`).join(' ') : '';
  const dims = r.width && r.height ? `<meta property="og:video:width" content="${r.width}"><meta property="og:video:height" content="${r.height}">` : '';

  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${esc(site)}</title>
${indexable}
<meta property="og:site_name" content="${esc(site)}">
<meta property="og:type" content="video.other">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${origin}/c/${r.id}">
<meta property="og:video" content="${video}"><meta property="og:video:secure_url" content="${video}"><meta property="og:video:type" content="video/mp4">${dims}
${thumb ? `<meta property="og:image" content="${thumb}"><meta name="twitter:image" content="${thumb}">` : ''}
<meta name="twitter:card" content="${thumb ? 'summary_large_image' : 'summary'}">
<link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/app.css">
</head><body>
<header class="top"><a class="brand" href="/">${esc(site)}</a><nav><a href="/">Home</a><a href="/clips">Clips</a><a href="/profile">Profile</a></nav></header>
<main class="watch">
  <video controls playsinline preload="metadata" ${thumb ? `poster="/t/${r.id}"` : ''} src="/v/${r.id}"></video>
  <h1>${title}</h1>
  <p class="muted">${desc}</p>
  <p>${tags}</p>
  <p class="row">
    <button class="btn" id="copy">Copy link</button>
    <a class="btn ghost" href="/v/${r.id}?download=1">Download</a>
    ${auth?.kind === 'owner' ? '<a class="btn ghost" href="/clips">Manage</a>' : ''}
  </p>
</main>
<script>document.getElementById('copy').onclick=async function(){try{await navigator.clipboard.writeText(location.href);this.textContent='Copied!'}catch(e){prompt('Copy this link',location.href)}}</script>
</body></html>`;
  return new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** Stream a video/thumbnail from R2 with Range support so seeking works. */
export async function serveObject(
  env: Env, req: Request, key: string, type: string, cache: string, filename?: string,
): Promise<Response> {
  const wantsDownload = new URL(req.url).searchParams.get('download') === '1';
  const range = req.headers.get('range');

  if (req.method === 'HEAD') {
    const h = await env.VIDEOS.head(key);
    if (!h) return fail(404, 'Not found');
    const headers = new Headers();
    h.writeHttpMetadata(headers);
    headers.set('etag', h.httpEtag);
    headers.set('accept-ranges', 'bytes');
    headers.set('content-length', String(h.size));
    headers.set('cache-control', cache);
    if (!headers.get('content-type')) headers.set('content-type', type);
    return new Response(null, { status: 200, headers });
  }

  const obj = await env.VIDEOS.get(key, range ? { range: req.headers } : undefined);
  if (!obj) return fail(404, 'Not found');
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', cache);
  if (!headers.get('content-type')) headers.set('content-type', type);
  if (filename) headers.set('content-disposition', `${wantsDownload ? 'attachment' : 'inline'}; filename="${filename.replace(/[^\w.\- ]/g, '_')}"`);

  let status = 200;
  const r = obj.range as { offset?: number; length?: number; suffix?: number } | undefined;
  if (range && r) {
    const start = r.offset ?? Math.max(0, obj.size - (r.suffix ?? 0));
    const length = r.length ?? obj.size - start;
    headers.set('content-range', `bytes ${start}-${start + length - 1}/${obj.size}`);
    headers.set('content-length', String(length));
    status = 206;
  } else {
    headers.set('content-length', String(obj.size));
  }
  return new Response(obj.body, { status, headers });
}
