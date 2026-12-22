// Loads the real pages in jsdom against a running Worker and checks what a visitor would see.
import { JSDOM } from 'jsdom';
const BASE = process.env.BASE ?? 'http://127.0.0.1:8787';
const PASS = process.env.PASS ?? 'correct horse battery staple';
let failures = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failures++; };

// ---- seed: one public clip uploaded through the real API
const login = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: PASS }) });
const cookie = login.headers.get('set-cookie').split(';')[0];
const owner = { cookie, 'x-fb': '1', 'content-type': 'application/json' };
const pair = await (await fetch(BASE + '/api/pair/start', { method: 'POST', headers: owner })).json();
const claim = await (await fetch(BASE + '/api/pair/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: pair.code, name: 'Pixel' }) })).json();
const dev = { authorization: 'Bearer ' + claim.token };
const body = new Uint8Array(2000).fill(7);
const created = await (await fetch(BASE + '/api/uploads', { method: 'POST', headers: { ...dev, 'content-type': 'application/json' }, body: JSON.stringify({ clientKey: 'page-test', title: 'Insane <b>1v4</b> clutch', game: 'Valorant', tags: ['clutch'], durationMs: 31000, size: body.length, mime: 'video/mp4' }) })).json();
await fetch(`${BASE}/api/uploads/${created.id}/parts/1`, { method: 'PUT', headers: dev, body });
await fetch(`${BASE}/api/uploads/${created.id}/thumb`, { method: 'PUT', headers: { ...dev, 'content-type': 'image/jpeg' }, body: new Uint8Array(300).fill(1) });
await fetch(`${BASE}/api/uploads/${created.id}/complete`, { method: 'POST', headers: dev });
await fetch(`${BASE}/api/clips/${created.id}`, { method: 'PATCH', headers: owner, body: JSON.stringify({ visibility: 'public' }) });

// ---- helper: open a page in jsdom
async function open(path, withCookie) {
  const html = await (await fetch(BASE + path)).text();
  const errors = [];
  const dom = new JSDOM(html, {
    url: BASE + path, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
    beforeParse(win) {
      win.fetch = (u, init = {}) => {
        const headers = { ...(init.headers || {}) };
        if (withCookie) headers.cookie = cookie;
        return fetch(new URL(u, BASE).href, { ...init, headers });
      };
      win.addEventListener('error', (e) => errors.push(String(e.message || e.error)));
      win.console.error = (...a) => errors.push(a.join(' '));
    },
  });
  return { dom, doc: dom.window.document, errors };
}
async function waitFor(doc, fn, ms = 6000) {
  const t = Date.now();
  while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch {} await new Promise((r) => setTimeout(r, 50)); }
  return null;
}

// ---- Home (anonymous)
let p = await open('/', false);
const card = await waitFor(p.doc, () => p.doc.querySelector('.card'));
ok(!!card, 'Home: public clip card is shown');
ok(card?.querySelector('h3')?.textContent === 'Insane <b>1v4</b> clutch' && !card.querySelector('h3 b'), 'Home: title is shown as text (HTML is not injected)');
ok(card?.querySelector('.dur')?.textContent === '0:31', 'Home: duration formatted');
ok(card?.querySelector('img')?.getAttribute('src') === `/t/${created.id}`, 'Home: thumbnail wired up');
ok(p.doc.querySelector('.chip')?.textContent === 'All' && [...p.doc.querySelectorAll('.chip')].some((c) => c.textContent === 'Valorant'), 'Home: game filter chips');
ok(p.doc.querySelector('.brand')?.textContent === 'My Flashback clips', 'Home: site name in header');
ok(p.errors.length === 0, 'Home: no script errors ' + p.errors.join('|'));

// ---- Clips (anonymous) -> sign-in form
p = await open('/clips', false);
const pw = await waitFor(p.doc, () => p.doc.querySelector('input[type=password]'));
ok(!!pw, 'Clips: signed-out visitors see a sign-in form');
ok(!p.doc.querySelector('.item'), 'Clips: no clip management visible when signed out');
ok(p.errors.length === 0, 'Clips (signed out): no script errors ' + p.errors.join('|'));

// ---- Clips (owner)
p = await open('/clips', true);
const item = await waitFor(p.doc, () => p.doc.querySelector('.item'));
ok(!!item, 'Clips: owner sees their clip list');
ok(/of .* used/.test(p.doc.querySelector('.panel .muted')?.textContent ?? ''), 'Clips: storage meter text');
const btns = [...(item?.querySelectorAll('button') ?? [])].map((b) => b.textContent);
ok(['Edit', 'Copy link', 'Delete'].every((t) => btns.includes(t)), 'Clips: edit / copy / delete buttons');
ok(item?.querySelector('.badge.public')?.textContent === 'public', 'Clips: visibility badge');
const connect = [...p.doc.querySelectorAll('button')].find((b) => b.textContent === 'Connect a phone');
connect.click();
const code = await waitFor(p.doc, () => p.doc.querySelector('.code')?.textContent);
ok(/^[A-Z2-9]{8}$/.test(code ?? ''), 'Clips: pairing code appears after tapping Connect a phone');
ok(!!p.doc.querySelector('.qr svg'), 'Clips: QR code is drawn');
const deep = [...p.doc.querySelectorAll('a.btn')].find((a) => a.textContent === 'Open in Flashback')?.getAttribute('href');
ok(deep?.startsWith('flashback://pair?site=') && deep.includes('code=' + code), 'Clips: "Open in Flashback" deep link is correct');
const devs = await waitFor(p.doc, () => p.doc.body.textContent.includes('Connected phones') && p.doc.body.textContent.includes('Pixel'));
ok(!!devs, 'Clips: connected phone is listed');
ok(p.errors.length === 0, 'Clips (owner): no script errors ' + p.errors.join('|'));

// ---- Profile (owner)
p = await open('/profile', true);
const grid = await waitFor(p.doc, () => p.doc.querySelector('.grid .card'));
ok(!!grid, 'Profile: latest clips shown');
ok(/1 public clip/.test(p.doc.body.textContent), 'Profile: stats shown');
ok(!!p.doc.querySelector('textarea'), 'Profile: owner sees the edit form');
p = await open('/profile', false);
await waitFor(p.doc, () => p.doc.querySelector('.panel'));
ok(!p.doc.querySelector('textarea'), 'Profile: visitors do not see the edit form');
ok(p.errors.length === 0, 'Profile: no script errors ' + p.errors.join('|'));

// ---- clip page + XSS check on the server-rendered page
const html = await (await fetch(`${BASE}/c/${created.id}`, { headers: { 'user-agent': 'Discordbot/2.0' } })).text();
ok(html.includes('og:title" content="Insane &lt;b&gt;1v4&lt;/b&gt; clutch"') && !html.includes('<b>1v4'), 'Clip page: title is HTML-escaped');
ok(!html.includes('noindex'), 'Clip page: public clips are indexable');

console.log(failures ? `\n${failures} FAILED` : '\nAll page checks passed');
process.exit(failures ? 1 : 0);
