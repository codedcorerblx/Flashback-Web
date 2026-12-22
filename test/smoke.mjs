// End-to-end smoke test. Start the Worker first:  npx wrangler dev --port 8787
const BASE = process.env.BASE ?? 'http://127.0.0.1:8787';
const PASS = process.env.PASS ?? 'correct horse battery staple';
let failures = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failures++; };
const J = (r) => r.json();

async function call(path, { method = 'GET', body, headers = {}, cookie, token, raw } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  if (cookie && method !== 'GET') h['x-fb'] = '1';
  if (token) h.authorization = 'Bearer ' + token;
  let b = body;
  if (body && !raw && typeof body === 'object') { b = JSON.stringify(body); h['content-type'] = 'application/json'; }
  return fetch(BASE + path, { method, headers: h, body: b, redirect: 'manual' });
}

// --- health / auth
let r = await call('/api/health');
ok(r.status === 200 && (await J(r)).configured === true, 'health says configured');

r = await call('/api/clips?mine=1');
ok(r.status === 200 && (await J(r)).items.length === 0, 'anonymous cannot use mine=1 (sees only public, none yet)');

r = await call('/api/login', { method: 'POST', body: { passphrase: 'nope' } });
ok(r.status === 401, 'wrong passphrase rejected');

r = await call('/api/login', { method: 'POST', body: { passphrase: PASS } });
const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
ok(r.status === 200 && cookie.startsWith('fb_session='), 'login sets session cookie');

r = await call('/api/me', { cookie });
ok((await J(r)).owner === true, '/api/me recognises the owner');

r = await fetch(BASE + '/api/pair/start', { method: 'POST', headers: { cookie } });
ok(r.status === 403, 'cookie write without x-fb header is refused (CSRF guard)');

// --- pairing
r = await call('/api/pair/start', { method: 'POST', cookie });
const pair = await J(r);
ok(r.status === 200 && /^[A-Z2-9]{8}$/.test(pair.code) && pair.link.startsWith('flashback://pair?site='), 'pair/start returns a code + deep link');

r = await call('/api/pair/claim', { method: 'POST', body: { code: 'WRONGCODE', name: 'x' } });
ok(r.status === 400, 'bad pairing code rejected');

r = await call('/api/pair/claim', { method: 'POST', body: { code: pair.code, name: 'Test phone' } });
const claim = await J(r);
ok(r.status === 200 && claim.token.startsWith('fbd_'), 'pair/claim returns a device token');
const token = claim.token;

r = await call('/api/pair/claim', { method: 'POST', body: { code: pair.code, name: 'again' } });
ok(r.status === 400, 'pairing code is single-use');

r = await call('/api/device', { token });
ok(r.status === 200, 'device token is accepted');
r = await call('/api/device', { token: 'fbd_bogus' });
ok(r.status === 401, 'bogus device token rejected');

// --- upload: 8 MiB + 1 MiB + ... = 2 parts
const PART = 8 * 1024 * 1024;
const size = PART + 1234567;
const data = new Uint8Array(size);
for (let i = 0; i < size; i++) data[i] = (i * 31 + 7) & 255;

r = await call('/api/uploads', { method: 'POST', token, body: { clientKey: 'test-key-1', title: 'My first clip', game: 'Test Game', tags: ['funny', 'win', 'Funny'], durationMs: 30000, width: 1280, height: 720, size, mime: 'video/x-matroska' } });
ok(r.status === 415, 'MKV upload refused with a clear message');

r = await call('/api/uploads', { method: 'POST', token, body: { clientKey: 'test-key-1', title: 'My first clip', game: 'Test Game', tags: ['funny', 'win', 'Funny'], durationMs: 30000, width: 1280, height: 720, size, mime: 'video/mp4' } });
const up = await J(r);
ok(r.status === 201 && up.partCount === 2 && up.partSize === PART, 'upload created: 2 parts');
const id = up.id;

r = await call('/api/uploads', { method: 'POST', token, body: { clientKey: 'test-key-1', size, mime: 'video/mp4' } });
const again = await J(r);
ok(again.id === id && again.status === 'uploading', 'same clientKey resumes instead of duplicating');

r = await call(`/api/uploads/${id}/parts/1`, { method: 'PUT', token, raw: true, body: data.slice(0, 1000) });
ok(r.status === 400, 'wrong part size is rejected');

r = await call(`/api/uploads/${id}/parts/1`, { method: 'PUT', token, raw: true, body: data.slice(0, PART) });
ok(r.status === 200, 'part 1 uploaded');

r = await call(`/api/uploads/${id}/complete`, { method: 'POST', token });
const missing = await J(r);
ok(r.status === 409 && missing.missing.join() === '2', 'complete refuses while part 2 is missing');

r = await call(`/api/uploads/${id}`, { token });
ok((await J(r)).parts.length === 1, 'status shows 1 part done (resume info)');

r = await call(`/api/uploads/${id}/parts/2`, { method: 'PUT', token, raw: true, body: data.slice(PART) });
ok(r.status === 200, 'part 2 uploaded');

const thumb = new Uint8Array(5000).fill(0xff);
r = await call(`/api/uploads/${id}/thumb`, { method: 'PUT', token, raw: true, headers: { 'content-type': 'image/jpeg' }, body: thumb });
ok(r.status === 200, 'thumbnail uploaded');

r = await call(`/api/uploads/${id}/complete`, { method: 'POST', token });
const done = await J(r);
ok(r.status === 200 && done.status === 'ready' && done.size === size && done.tags.join() === 'funny,win', 'upload completed; tags de-duplicated');

r = await call('/api/uploads', { method: 'POST', token, body: { clientKey: 'test-key-1', size, mime: 'video/mp4' } });
ok((await J(r)).status === 'ready', 'finished clientKey reports ready (no re-upload)');

// --- serving
r = await call(`/v/${id}`);
ok(r.status === 200, 'unlisted clip plays for anyone with the link');
const full = new Uint8Array(await r.arrayBuffer());
ok(full.length === size && full[12345] === data[12345] && full[size - 1] === data[size - 1], 'downloaded bytes match what was uploaded');

r = await call(`/v/${id}`, { headers: { range: 'bytes=100-199' } });
const part = new Uint8Array(await r.arrayBuffer());
ok(r.status === 206 && r.headers.get('content-range') === `bytes 100-199/${size}` && part.length === 100 && part[0] === data[100], 'Range request returns 206 with correct bytes');

r = await call(`/v/${id}`, { headers: { range: 'bytes=-50' } });
ok(r.status === 206 && (await r.arrayBuffer()).byteLength === 50, 'suffix range works (browsers use this)');

r = await call(`/v/${id}`, { method: 'HEAD' });
ok(r.status === 200 && r.headers.get('content-length') === String(size) && r.headers.get('accept-ranges') === 'bytes', 'HEAD reports length and range support');

r = await call(`/t/${id}`);
ok(r.status === 200 && (await r.arrayBuffer()).byteLength === 5000, 'thumbnail served');

r = await call(`/c/${id}`, { headers: { 'user-agent': 'Mozilla/5.0' } });
const html = await r.text();
ok(r.status === 200 && html.includes('og:video') && html.includes('My first clip') && html.includes('noindex'), 'clip page has OpenGraph tags (and noindex while unlisted)');

// --- visibility rules
r = await call('/api/clips');
ok((await J(r)).items.length === 0, 'unlisted clip is not in the public list');

r = await call(`/api/clips/${id}`, { method: 'PATCH', cookie, body: { visibility: 'public', title: 'Renamed', tags: ['a', 'b'] } });
ok(r.status === 200 && (await J(r)).visibility === 'public', 'owner can edit a clip');

r = await call('/api/clips');
const list = await J(r);
ok(list.items.length === 1 && list.items[0].title === 'Renamed', 'public clip shows in the public list');

r = await call('/api/clips?tag=b');
ok((await J(r)).items.length === 1, 'tag filter works');
r = await call('/api/clips?tag=zzz');
ok((await J(r)).items.length === 0, 'tag filter excludes others');
r = await call('/api/games');
ok((await J(r)).games[0].game === 'Test Game', 'games list works');

r = await call(`/api/clips/${id}`, { method: 'PATCH', token, body: { title: 'hax' } });
ok(r.status === 403, 'a paired phone cannot edit/delete (owner only)');
r = await call(`/api/clips/${id}`, { method: 'DELETE', token });
ok(r.status === 403, 'a paired phone cannot delete clips');

r = await call(`/api/clips/${id}`, { method: 'PATCH', cookie, body: { visibility: 'private' } });
r = await call(`/v/${id}`);
ok(r.status === 404, 'private clip is hidden from anonymous visitors');
r = await call(`/c/${id}`);
ok(r.status === 404, 'private clip page is hidden too');
r = await call(`/v/${id}`, { cookie });
ok(r.status === 200, 'owner can still watch a private clip');

r = await call('/api/stats', { cookie });
const st = await J(r);
ok(st.usedBytes === size && st.limitBytes > size, 'storage stats are right');

// --- storage cap (declared sizes are reserved, so two 4 GiB uploads fill most of the 9 GB limit)
const GiB4 = 4 * 1024 * 1024 * 1024;
const reserved = [];
for (const k of ['cap-1', 'cap-2']) {
  r = await call('/api/uploads', { method: 'POST', token, body: { clientKey: k, size: GiB4, mime: 'video/mp4' } });
  const j = await J(r);
  ok(r.status === 201, `reserving ${k} (4 GiB) is allowed`);
  reserved.push(j.id);
}
r = await call('/api/uploads', { method: 'POST', token, body: { clientKey: 'cap-3', size: GiB4, mime: 'video/mp4' } });
const capErr = await J(r);
ok(r.status === 507 && capErr.limitBytes > 0, 'a third 4 GiB upload is refused: storage limit reached');
for (const rid of reserved) await call(`/api/uploads/${rid}`, { method: 'DELETE', token });
r = await call('/api/uploads', { method: 'POST', token, body: { clientKey: 'cap-4', size: 1000, mime: 'video/mp4' } });
const c4 = await J(r);
ok(r.status === 201, 'space frees up again after aborting');
await call(`/api/uploads/${c4.id}`, { method: 'DELETE', token });

// --- devices + delete
r = await call('/api/devices', { cookie });
const devs = await J(r);
ok(devs.devices.length === 1, 'device is listed');
r = await call(`/api/devices/${devs.devices[0].id}`, { method: 'DELETE', cookie });
r = await call('/api/device', { token });
ok(r.status === 401, 'revoked device token stops working');

r = await call(`/api/clips/${id}`, { method: 'DELETE', cookie });
ok(r.status === 200, 'owner can delete a clip');
r = await call(`/v/${id}`, { cookie });
ok(r.status === 404, 'deleted clip is gone from storage');

// --- abort flow
r = await call('/api/pair/start', { method: 'POST', cookie });
const c2 = await J(r);
r = await call('/api/pair/claim', { method: 'POST', body: { code: c2.code, name: 'p2' } });
const t2 = (await J(r)).token;
r = await call('/api/uploads', { method: 'POST', token: t2, body: { clientKey: 'abort-me', size: 1000, mime: 'video/mp4' } });
const ab = await J(r);
r = await call(`/api/uploads/${ab.id}`, { method: 'DELETE', token: t2 });
r = await call(`/api/uploads/${ab.id}`, { token: t2 });
ok(r.status === 404, 'aborted upload disappears');

// --- sign out
r = await call('/api/logout', { method: 'POST', cookie });
ok(r.status === 200, 'logout ok');
r = await call('/api/clips?mine=1', { cookie: 'fb_session=garbage.value' });
ok(r.status === 200 && (await J(r)).items.length === 0, 'a forged cookie gets no owner access');

console.log(failures ? `\n${failures} FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
