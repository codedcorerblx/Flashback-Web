/* Tiny shared helpers for the Flashback site. Plain script, no build step. */
(function () {
  var FB = (window.FB = {});

  FB.$ = function (sel, root) { return (root || document).querySelector(sel); };

  /** el('div', {class:'x', onclick: fn, text:'hi'}, child, child...) - builds DOM safely (never uses innerHTML). */
  FB.el = function (tag, attrs) {
    var n = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined || c === false) continue;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return n;
  };

  FB.api = async function (path, o) {
    o = o || {};
    var headers = Object.assign({}, o.headers);
    var init = { method: o.method || 'GET', headers: headers, credentials: 'same-origin' };
    if (init.method !== 'GET') headers['x-fb'] = '1';
    if (o.body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(o.body); }
    var r = await fetch(path, init);
    var data = null;
    try { data = await r.json(); } catch (e) { /* no body */ }
    if (!r.ok) {
      var err = new Error((data && data.error) || 'Error ' + r.status);
      err.status = r.status; err.data = data;
      throw err;
    }
    return data;
  };

  FB.fmtDur = function (ms) {
    var s = Math.round((ms || 0) / 1000);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  FB.fmtSize = function (b) {
    b = b || 0;
    if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
    if (b >= 1048576) return Math.round(b / 1048576) + ' MB';
    return Math.round(b / 1024) + ' KB';
  };
  FB.ago = function (ts) {
    var s = Math.max(1, Math.round((Date.now() - ts) / 1000));
    var u = [[31536000, 'y'], [2592000, 'mo'], [604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'm']];
    for (var i = 0; i < u.length; i++) if (s >= u[i][0]) return Math.floor(s / u[i][0]) + u[i][1] + ' ago';
    return 'just now';
  };

  FB.toast = function (msg) {
    var t = FB.el('div', { class: 'toast', text: msg });
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2600);
  };

  /** Top bar: site name, nav, sign-in state. Returns {profile, me}. */
  FB.header = async function (active) {
    var hdr = FB.$('#hdr');
    var res = await Promise.all([FB.api('/api/profile'), FB.api('/api/me')]);
    var profile = res[0], me = res[1];
    document.title = (active ? active + ' · ' : '') + profile.name;
    var links = [['Home', '/'], ['Clips', '/clips'], ['Profile', '/profile']].map(function (l) {
      return FB.el('a', { href: l[1], class: l[0] === active ? 'on' : '', text: l[0] });
    });
    var nav = FB.el('nav', {}, links[0], links[1], links[2]);
    if (me.owner) {
      nav.appendChild(FB.el('button', {
        text: 'Sign out',
        onclick: async function () { await FB.api('/api/logout', { method: 'POST' }); location.href = '/'; },
      }));
    }
    hdr.textContent = '';
    hdr.appendChild(FB.el('a', { class: 'brand', href: '/', text: profile.name }));
    hdr.appendChild(nav);
    return { profile: profile, me: me };
  };

  FB.card = function (c) {
    var thumb = FB.el('div', { class: 'thumb' });
    if (c.hasThumb) thumb.appendChild(FB.el('img', { src: '/t/' + c.id, alt: '', loading: 'lazy' }));
    thumb.appendChild(FB.el('span', { class: 'dur', text: FB.fmtDur(c.durationMs) }));
    var sub = [c.game, c.views + ' view' + (c.views === 1 ? '' : 's'), FB.ago(c.createdAt)].filter(Boolean).join(' · ');
    return FB.el('a', { class: 'card', href: '/c/' + c.id }, thumb,
      FB.el('div', { class: 'meta' }, FB.el('h3', { text: c.title }), FB.el('p', { text: sub })));
  };
})();
