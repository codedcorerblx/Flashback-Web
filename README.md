# Flashback site

Your own clip website for the Flashback Android app, running entirely on a free Cloudflare account:
**Workers** (site + API) · **R2** (videos and thumbnails) · **D1** (clip details).
No servers to run, no API keys to copy around.

## Set it up (about 5 minutes)

1. Put this folder in a **public** GitHub repository (the Deploy button needs a public repo).
2. Open this link, replacing `YOU/REPO`:

   `https://deploy.workers.cloudflare.com/?url=https://github.com/YOU/REPO`

   or add a button to your README:

   ```md
   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YOU/REPO)
   ```
3. Sign in to Cloudflare when asked. It creates the **R2 bucket** and **D1 database** for you, runs the
   database setup, and asks for one thing: **your sign-in password** (`OWNER_PASSPHRASE`).
4. Open your new site (`something.workers.dev`), go to **Clips**, sign in, and tap **Connect a phone**.
   On the phone, tap *Open in Flashback* (or scan the QR code). The app is now paired.

> Cloudflare may ask for a payment method to switch on R2. Nothing is charged inside the free allowance
> (10 GB storage). The site refuses uploads past `STORAGE_LIMIT_GB` (default 9) so you stay under it.

## What the free plan covers

| | Free allowance |
|---|---|
| Static pages | free and unlimited |
| Worker requests (API, clip pages, video streaming) | 100,000 a day |
| R2 | 10 GB storage, 1M writes + 10M reads a month, free egress |
| D1 | 5 GB, 5M row reads + 100k row writes a day |

A 30-second clip at default quality is about 15 MB, so roughly 600 clips fit in the default cap.

## Pages

- **Home**: public clips with game filters.
- **Clips**: sign in, storage meter, pair phones, edit/delete clips, change who can watch.
- **Profile**: your name and bio, stats, your latest clips.
- **/c/&lt;id&gt;**: the watch page. Has Open Graph tags, so the link shows a playable embed in Discord/Telegram.

Visibility per clip: **public** (on your home page) · **unlisted** (anyone with the link, the default) · **private** (only you).

## Security notes

- Only you sign in (passphrase, 8 failed tries then a 15-minute pause). Viewers need no account.
- The session cookie is signed, `HttpOnly`, `SameSite=Lax`; writes made from the browser also need a custom header (CSRF guard).
- Each phone gets its own token (stored hashed). You can disconnect a phone on the Clips page. A phone can
  upload but **cannot edit or delete** clips.
- Pairing codes last 10 minutes and work once.
- Uploads must be **MP4 (H.264)** so every browser can play them. MKV/H.265 are rejected.

## Phone API (what the Flashback app talks to)

All phone calls send `Authorization: Bearer <device token>`.

| Call | Purpose |
|---|---|
| `POST /api/pair/claim` `{code, name}` | trade a pairing code for `{token, site, siteName}` |
| `GET /api/device` | check the token still works |
| `POST /api/uploads` `{clientKey,title,game,tags,durationMs,width,height,size,mime,createdAt,visibility?}` | start or resume. Same `clientKey` never duplicates. Returns `{id,status,partSize,partCount,parts[]}` (or `status:"ready"` if already uploaded) |
| `PUT /api/uploads/:id/parts/:n` (raw bytes, `Content-Length`) | upload part `n`. Every part is exactly `partSize` (8 MiB) except the last |
| `PUT /api/uploads/:id/thumb` (`image/jpeg`, max 2 MB) | thumbnail |
| `GET /api/uploads/:id` | which parts are done (for resuming) |
| `POST /api/uploads/:id/complete` | finish; returns `{id, url, ...}`. `409 {missing:[...]}` if parts are missing |
| `DELETE /api/uploads/:id` | abort |

Errors: `415` not MP4, `507` out of storage, `411` missing Content-Length, `401` token revoked.

## Develop locally

```bash
npm install
cp .dev.vars.example .dev.vars        # set OWNER_PASSPHRASE
npm run db:migrations:local
npx wrangler dev --local               # http://localhost:8787
node test/smoke.mjs                    # API end-to-end checks (needs the server running)
npm i --no-save jsdom && node test/pages.mjs   # page checks
```

Manual deploy instead of the button: `npx wrangler login`, then `npm run deploy`
(applies the database setup and deploys), then add the secret: `npx wrangler secret put OWNER_PASSPHRASE`.

## Changing the storage cap

Edit `STORAGE_LIMIT_GB` in `wrangler.jsonc` (or in the Cloudflare dashboard under Variables).
