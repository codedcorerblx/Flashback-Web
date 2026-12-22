(async function () {
  var info = await FB.header('Profile');
  var root = FB.$('#root');
  var profile = info.profile;

  var stats = await FB.api('/api/stats');
  var head = FB.el('div', { class: 'panel' },
    FB.el('h2', { style: 'font-size:26px', text: profile.name }),
    FB.el('p', { class: 'muted', text: profile.bio || 'No bio yet.' }),
    FB.el('p', { class: 'muted', text: stats.publicClips + ' public clip' + (stats.publicClips === 1 ? '' : 's') + '  ·  ' + stats.publicViews + ' views' }));
  root.appendChild(head);

  // owner can edit
  if (info.me.owner) {
    var name = FB.el('input', { value: profile.name, maxlength: '60' });
    var bio = FB.el('textarea', { rows: '3', maxlength: '400' });
    bio.value = profile.bio || '';
    var vis = FB.el('select', {},
      FB.el('option', { value: 'public', text: 'Public' }),
      FB.el('option', { value: 'unlisted', text: 'Unlisted (anyone with the link)' }),
      FB.el('option', { value: 'private', text: 'Private (only me)' }));
    vis.value = profile.defaultVisibility;
    var msg = FB.el('p', { class: 'muted' });
    root.appendChild(FB.el('div', { class: 'panel' },
      FB.el('h2', { text: 'Edit profile' }),
      FB.el('label', { text: 'Site name' }), name,
      FB.el('label', { text: 'Bio' }), bio,
      FB.el('label', { text: 'New uploads are' }), vis,
      FB.el('p', {}, FB.el('button', { class: 'btn', text: 'Save', onclick: async function () {
        try {
          await FB.api('/api/profile', { method: 'PUT', body: { name: name.value, bio: bio.value, defaultVisibility: vis.value } });
          msg.textContent = 'Saved.'; FB.toast('Saved');
        } catch (e) { msg.textContent = e.message; }
      } })), msg));
  }

  var data = await FB.api('/api/clips?limit=12');
  if (data.items.length) {
    root.appendChild(FB.el('h2', { text: 'Latest clips' }));
    var grid = FB.el('div', { class: 'grid' });
    data.items.forEach(function (c) { grid.appendChild(FB.card(c)); });
    root.appendChild(grid);
  }
})();
