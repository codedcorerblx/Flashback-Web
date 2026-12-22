(async function () {
  var info = await FB.header('Home');
  FB.$('#siteName').textContent = info.profile.name;
  FB.$('#bio').textContent = info.profile.bio || '';

  var grid = FB.$('#grid'), more = FB.$('#more'), empty = FB.$('#empty'), chips = FB.$('#chips');
  var state = { game: '', cursor: null, loading: false };

  async function load(reset) {
    if (state.loading) return;
    state.loading = true;
    if (reset) { grid.textContent = ''; state.cursor = null; }
    var qs = new URLSearchParams({ limit: '24' });
    if (state.game) qs.set('game', state.game);
    if (state.cursor) qs.set('cursor', String(state.cursor));
    try {
      var data = await FB.api('/api/clips?' + qs);
      data.items.forEach(function (c) { grid.appendChild(FB.card(c)); });
      state.cursor = data.next;
      more.hidden = !data.next;
      empty.hidden = grid.children.length > 0;
    } finally { state.loading = false; }
  }

  var games = (await FB.api('/api/games')).games;
  if (games.length) {
    var all = [{ game: '', n: 0 }].concat(games);
    all.forEach(function (g) {
      var b = FB.el('button', { class: 'chip' + (g.game === state.game ? ' on' : ''), text: g.game || 'All' });
      b.addEventListener('click', function () {
        state.game = g.game;
        Array.prototype.forEach.call(chips.children, function (x) { x.classList.remove('on'); });
        b.classList.add('on');
        load(true);
      });
      chips.appendChild(b);
    });
  }
  more.addEventListener('click', function () { load(false); });
  load(true);
})();
