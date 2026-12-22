/* Owner dashboard: sign in, connect phones, manage clips. */
(async function () {
  var info = await FB.header('Clips');
  var root = FB.$('#root');

  // ---- not set up yet
  if (!info.me.configured) {
    root.appendChild(FB.el('div', { class: 'panel' },
      FB.el('h2', { text: 'One last step' }),
      FB.el('p', { text: 'This site has no sign-in password yet.' }),
      FB.el('p', { class: 'muted', text: 'In the Cloudflare dashboard open Workers & Pages, pick this site, then Settings > Variables and Secrets, and add a secret named OWNER_PASSPHRASE. Reload this page afterwards.' })));
    return;
  }

  // ---- sign in
  if (!info.me.owner) {
    var pass = FB.el('input', { type: 'password', placeholder: 'Passphrase', autocomplete: 'current-password' });
    var err = FB.el('p', { class: 'err' });
    var go = FB.el('button', { class: 'btn', text: 'Sign in' });
    async function login() {
      go.disabled = true; err.textContent = '';
      try { await FB.api('/api/login', { method: 'POST', body: { passphrase: pass.value } }); location.reload(); }
      catch (e) { err.textContent = e.message; go.disabled = false; }
    }
    go.addEventListener('click', login);
    pass.addEventListener('keydown', function (e) { if (e.key === 'Enter') login(); });
    root.appendChild(FB.el('div', { class: 'panel', style: 'max-width:420px;margin:40px auto' },
      FB.el('h2', { text: 'Sign in' }),
      FB.el('p', { class: 'muted', text: 'Only you need to sign in. Everyone else can watch your public and unlisted clips without an account.' }),
      pass, err, FB.el('p', {}, go)));
    return;
  }

  // ---- dashboard
  var storage = FB.el('div', { class: 'panel' });
  var pairing = FB.el('div', { class: 'panel' });
  var clipsBox = FB.el('div', { class: 'panel' });
  root.appendChild(storage); root.appendChild(pairing); root.appendChild(clipsBox);

  async function renderStorage() {
    var s = await FB.api('/api/stats');
    var pct = s.limitBytes ? Math.min(100, (s.usedBytes / s.limitBytes) * 100) : 0;
    var bar = FB.el('div', { class: 'meter' }, FB.el('i', { style: 'width:' + pct.toFixed(1) + '%' }));
    storage.textContent = '';
    storage.appendChild(FB.el('h2', { text: 'Storage' }));
    storage.appendChild(bar);
    storage.appendChild(FB.el('p', { class: 'muted',
      text: FB.fmtSize(s.usedBytes) + ' of ' + FB.fmtSize(s.limitBytes) + ' used  ·  ' + s.totalClips + ' clip' + (s.totalClips === 1 ? '' : 's') }));
  }

  // ---- connect a phone
  var devicesBox = FB.el('div');
  var pairOut = FB.el('div');
  var pairBtn = FB.el('button', { class: 'btn', text: 'Connect a phone' });
  pairing.appendChild(FB.el('h2', { text: 'Flashback app' }));
  pairing.appendChild(FB.el('p', { class: 'muted', text: 'Open this page on your phone and tap the button below, or scan the code with your phone camera. The app pairs itself and can then upload clips.' }));
  pairing.appendChild(FB.el('p', {}, pairBtn));
  pairing.appendChild(pairOut);
  pairing.appendChild(devicesBox);

  var timer = null;
  pairBtn.addEventListener('click', async function () {
    pairBtn.disabled = true;
    try {
      var p = await FB.api('/api/pair/start', { method: 'POST' });
      pairOut.textContent = '';
      var left = FB.el('p', { class: 'muted' });
      var holder = FB.el('div', { class: 'qr' });
      var qr = qrcode(0, 'M'); qr.addData(p.link); qr.make();
      holder.innerHTML = qr.createSvgTag({ scalable: true, margin: 0 }); // library-generated SVG only
      pairOut.appendChild(FB.el('div', { class: 'row', style: 'align-items:flex-start;gap:22px' },
        FB.el('div', {},
          FB.el('div', { class: 'muted', text: 'Pairing code' }),
          FB.el('div', { class: 'code', text: p.code }),
          FB.el('p', {}, FB.el('a', { class: 'btn', href: p.link, text: 'Open in Flashback' })),
          left),
        holder));
      if (timer) clearInterval(timer);
      timer = setInterval(function () {
        var s = Math.max(0, Math.round((p.expiresAt - Date.now()) / 1000));
        left.textContent = s > 0 ? 'Valid for ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') : 'Expired. Tap Connect a phone for a new code.';
        if (s <= 0) clearInterval(timer);
      }, 1000);
    } catch (e) { FB.toast(e.message); }
    pairBtn.disabled = false;
  });

  async function renderDevices() {
    var d = (await FB.api('/api/devices')).devices;
    devicesBox.textContent = '';
    if (!d.length) return;
    devicesBox.appendChild(FB.el('h2', { style: 'margin-top:22px', text: 'Connected phones' }));
    d.forEach(function (dev) {
      devicesBox.appendChild(FB.el('div', { class: 'row', style: 'justify-content:space-between;padding:8px 0;border-top:1px solid var(--surface2)' },
        FB.el('div', {}, FB.el('strong', { text: dev.name }), FB.el('div', { class: 'muted', text: 'Last seen ' + FB.ago(dev.lastSeen) })),
        FB.el('button', { class: 'btn ghost', text: 'Disconnect', onclick: async function () {
          if (!confirm('Disconnect ' + dev.name + '? It will stop being able to upload.')) return;
          await FB.api('/api/devices/' + dev.id, { method: 'DELETE' });
          renderDevices();
        } })));
    });
  }

  // ---- clips
  function editDialog(c, done) {
    var title = FB.el('input', { value: c.title });
    var game = FB.el('input', { value: c.game });
    var tags = FB.el('input', { value: c.tags.join(', '), placeholder: 'funny, clutch' });
    var vis = FB.el('select', {},
      FB.el('option', { value: 'public', text: 'Public: shown on your home page' }),
      FB.el('option', { value: 'unlisted', text: 'Unlisted: anyone with the link' }),
      FB.el('option', { value: 'private', text: 'Private: only you' }));
    vis.value = c.visibility;
    var err = FB.el('p', { class: 'err' });
    var dlg = FB.el('dialog', {},
      FB.el('h2', { text: 'Edit clip' }),
      FB.el('label', { text: 'Title' }), title,
      FB.el('label', { text: 'Game' }), game,
      FB.el('label', { text: 'Tags' }), tags,
      FB.el('label', { text: 'Who can watch' }), vis, err,
      FB.el('div', { class: 'row', style: 'margin-top:16px;justify-content:flex-end' },
        FB.el('button', { class: 'btn ghost', text: 'Cancel', onclick: function () { dlg.remove(); } }),
        FB.el('button', { class: 'btn', text: 'Save', onclick: async function () {
          try {
            await FB.api('/api/clips/' + c.id, { method: 'PATCH', body: { title: title.value, game: game.value, tags: tags.value.split(','), visibility: vis.value } });
            dlg.remove(); done();
          } catch (e) { err.textContent = e.message; }
        } })));
    document.body.appendChild(dlg);
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  }

  function clipItem(c) {
    var thumb = FB.el('a', { class: 'thumb', href: '/c/' + c.id });
    if (c.hasThumb) thumb.appendChild(FB.el('img', { src: '/t/' + c.id, alt: '', loading: 'lazy' }));
    thumb.appendChild(FB.el('span', { class: 'dur', text: FB.fmtDur(c.durationMs) }));
    var sub = [c.game, FB.fmtSize(c.size), c.views + ' view' + (c.views === 1 ? '' : 's'), FB.ago(c.createdAt)].filter(Boolean).join(' · ');
    var item = FB.el('div', { class: 'item' }, thumb,
      FB.el('div', {},
        FB.el('h3', { text: c.title }),
        FB.el('p', {}, FB.el('span', { class: 'badge ' + c.visibility, text: c.visibility }), ' ' + sub),
        c.tags.length ? FB.el('p', { class: 'tag', text: c.tags.map(function (t) { return '#' + t; }).join(' ') }) : null),
      FB.el('div', { class: 'row' },
        FB.el('button', { class: 'btn ghost', text: 'Edit', onclick: function () { editDialog(c, renderClips); } }),
        FB.el('button', { class: 'btn ghost', text: 'Copy link', onclick: async function () {
          var link = location.origin + '/c/' + c.id;
          try { await navigator.clipboard.writeText(link); FB.toast('Link copied'); } catch (e) { prompt('Copy this link', link); }
        } }),
        FB.el('button', { class: 'btn danger', text: 'Delete', onclick: async function () {
          if (!confirm('Delete "' + c.title + '"? This cannot be undone.')) return;
          await FB.api('/api/clips/' + c.id, { method: 'DELETE' });
          renderClips(); renderStorage();
        } })));
    return item;
  }

  async function renderClips() {
    var data = await FB.api('/api/clips?mine=1&limit=60');
    clipsBox.textContent = '';
    clipsBox.appendChild(FB.el('h2', { text: 'Your clips' }));
    if (!data.items.length) {
      clipsBox.appendChild(FB.el('p', { class: 'muted', text: 'Nothing here yet. In the Flashback app, open a clip and choose Upload.' }));
      return;
    }
    data.items.forEach(function (c) { clipsBox.appendChild(clipItem(c)); });
  }

  await Promise.all([renderStorage(), renderDevices(), renderClips()]);
})();
