/* =============================================================================
   velo-updater.js  -  Settings > App Updates.

   The app reads the releases of the Velo-Updates repository on GitHub (every 12 hours, see VeloUpdater.java / VeloRelease.java).
   A release for this app is one whose tag, title or APK name says Messenger / Business; its TITLE is the version, its description is
   the "New Things", and the APK is attached to it. When the version is newer the APK is downloaded on Wi-Fi and installed after the app
   was NOT used for 2 minutes (Android may ask for one tap on "Install"), or at once with "Install now".
   This file shows the versions (oldest to newest), the New Things of each, and the Download / Install now buttons.
   ========================================================================== */
(function () {
  'use strict';
  if (window.__veloUpdater) return;
  window.__veloUpdater = true;

  function nat() { return window.VeloAndroid && typeof window.VeloAndroid.updateStatus === 'function' ? window.VeloAndroid : null; }
  function status() { var n = nat(); if (!n) return null; try { return JSON.parse(n.updateStatus()); } catch (e) { return null; } }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function ago(ms) {
    if (!ms) return 'not yet';
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }

  // ---- 1. the version in About, and what the App Updates row says
  function showVersion() {
    var st = status(), v = st ? st.apk : '';
    if (!v) { var n = window.VeloAndroid; if (n && typeof n.getWebVersion === 'function') { try { v = n.getWebVersion(); } catch (e) { return; } } }
    if (!v) return;
    var els = document.querySelectorAll('.about-ver');
    for (var i = 0; i < els.length; i++) els[i].textContent = 'Version ' + v;
    var sub = document.getElementById('vuRowSub');
    if (sub) sub.textContent = st && st.ready ? 'Version ' + st.ready + ' is ready to install' : st && st.available ? 'Version ' + st.available + ' is available' : 'Version ' + v + ' - you have the latest version';
  }

  // ---- 2. tiny Markdown: # headings, - lists, **bold**, `code`
  function mini(md) {
    var out = [], inList = false;
    String(md).replace(/\r/g, '').split('\n').filter(function (ln) { return !/^\s*(\*\*)?changed files\b/i.test(ln); }).forEach(function (ln) {
      var t = esc(ln).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
      var h = /^(#{1,3})\s+(.*)$/.exec(t), li = /^\s*[-*]\s+(.*)$/.exec(t);
      if (li) { if (!inList) { out.push('<ul>'); inList = true; } out.push('<li>' + li[1] + '</li>'); return; }
      if (inList) { out.push('</ul>'); inList = false; }
      if (h) out.push('<h4>' + h[2] + '</h4>'); else if (t.trim()) out.push('<p>' + t + '</p>');
    });
    if (inList) out.push('</ul>');
    return out.join('');
  }

  // ---- 3. the versions come from the app itself (it reads GitHub and keeps the list on the phone, so this also works with no internet)
  var NAMES = { velomsg: 'Velo Messenger', velobs: 'Velo Business' };
  function pv(v) { var m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v || ''); return m ? [+m[1], +m[2], +m[3]] : null; }
  function cmp(a, b) { var x = pv(a), y = pv(b); if (!x || !y) return 0; for (var i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; }
  function kb(n) { n = Number(n) || 0; return n > 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB'; }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function when(iso) { var d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : ''; }

  // ---- 4. the App Updates screen
  var wrap = null, poll = null, tick = null;
  var S = { app: 'velobs', list: [], sel: '', picked: false, st: null, msg: '', sig: '' };
  var CHECK_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="#04210f" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  function $(id) { return document.getElementById(id); }
  function build() {
    if (wrap) return wrap;
    var host = document.querySelector('.modal-wrap');
    host = host ? host.parentNode : document.body;
    wrap = document.createElement('div');
    wrap.className = 'modal-wrap vu-full';
    wrap.id = 'veloUpdModal';
    wrap.innerHTML = '<div class="modal-card vu-card"><button type="button" class="vu-x" data-close aria-label="Close"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>' +
      '<div class="vu-title" role="heading" aria-level="1">Velo Updates</div><div class="vu-sub">Your app version and its updates</div>' +
      '<div class="vu-status" id="vuStatus"></div><div id="vuApp"></div><div id="vuAct"></div>' +
      '<div class="vu-note" id="vuNote"></div>' +
      '<button type="button" class="vu-re" id="vuCheck">Refresh</button>' +
      '<p class="vu-foot">Velo looks at the Velo-Updates releases on GitHub every 12 hours, downloads a newer version on Wi-Fi, and installs it after you have not used the app for 2 minutes. Android may ask you to tap Install once.</p></div>';
    host.appendChild(wrap);
    wrap.addEventListener('click', function (e) {
      var t = e.target;
      if (t === wrap || (t.closest && t.closest('.vu-x'))) { close(); return; }
      var pt = t.closest ? t.closest('.vu-pt') : null;
      if (pt) { select(pt.getAttribute('data-v')); return; }
      if (t.closest && t.closest('#vuCheck')) { refresh(); return; }
      if (t.closest && t.closest('#vuDownload')) { act('updateDownloadNow'); return; }
      if (t.closest && t.closest('#vuInstall')) { act('updateInstallNow'); }
    });
    return wrap;
  }
  function say(text, cls, right) {
    var el = $('vuStatus'); if (!el) return;
    var icon = cls === 'done' ? '<span class="ic ok">' + CHECK_SVG + '</span>' : cls === 'bad' ? '<span class="ic no">!</span>' : '<span class="ic spin"></span>';
    el.className = 'vu-status' + (cls ? ' ' + cls : '');
    el.innerHTML = icon + '<span class="tx">' + esc(text) + '</span>' + (right ? '<small>' + esc(right) + '</small>' : '');
  }
  function listFrom(st) {
    var list = ((st && st.releases) || []).map(function (r) { return { version: r.v, notes: r.notes || '', date: r.date || '', size: r.size || 0, apk: !!r.apk }; });
    var seen = {};
    list.forEach(function (x) { seen[x.version] = 1; });
    if (st && st.apk && pv(st.apk) && !seen[st.apk]) list.push({ version: st.apk, local: true, notes: '', date: '', size: 0, apk: true });   // the version on this phone is always on the line
    list.sort(function (a, b) { return cmp(a.version, b.version); });
    return list;
  }
  function paintAct() {
    var el = $('vuAct'); if (!el) return;
    var s = S.st;
    if (!s) { el.innerHTML = ''; return; }
    var html = '';
    if (s.state === 'downloading') {
      html = '<div class="vu-act"><div class="vu-act-t">Downloading version ' + esc(s.available || s.ready || '') + '... ' + (s.progress || 0) + '%</div><div class="vu-bar"><i style="width:' + Math.max(3, s.progress || 0) + '%"></i></div></div>';
    } else if (s.state === 'ready' || s.state === 'installing') {
      var inst = s.state === 'installing';
      html = '<div class="vu-act ok"><div class="vu-act-t">Version ' + esc(s.ready) + ' is ready</div><div class="vu-act-s">' +
        (inst ? 'Installing... Android may ask you to tap Install.' : 'It installs by itself after you have not used Velo for 2 minutes.' + (s.canInstall ? '' : ' Android will ask you once to allow Velo to install updates.')) +
        '</div><button type="button" class="vu-btn" id="vuInstall"' + (inst ? ' disabled' : '') + '>' + (inst ? 'Installing...' : 'Install now') + '</button></div>';
    } else if (s.state === 'available') {
      html = '<div class="vu-act"><div class="vu-act-t">Version ' + esc(s.available) + ' is available' + (s.availableSize ? ' (' + kb(s.availableSize) + ')' : '') + '</div><div class="vu-act-s">It downloads by itself on Wi-Fi.</div><button type="button" class="vu-btn" id="vuDownload">Download now</button></div>';
    } else if (s.state === 'idle' && s.last) {
      html = '<div class="vu-act ok"><div class="vu-act-t">You have the latest version (' + esc(s.apk) + ')</div></div>';
    }
    el.innerHTML = html;
  }
  function note() {
    var s = S.st, el = $('vuNote'); if (!el) return;
    var out = [];
    if (S.msg) out.push('<b>' + esc(S.msg) + '</b>');
    if (s) {
      if (s.result) out.push(esc(s.result));
      if (s.last) out.push('Last checked: ' + ago(s.last));
    }
    el.innerHTML = out.join('<br>');
  }
  function paintApp() {
    var el = $('vuApp'); if (!el) return;
    var list = S.list, s = S.st;
    if (!list.length) { el.innerHTML = ''; return; }
    var latestLive = null; list.forEach(function (x) { if (!x.local) latestLive = x.version; });
    var pts = list.map(function (x, i) {
      var v = x.version, last = i === list.length - 1;
      var cls = 'vu-pt' + (v === S.sel ? ' sel' : '') + (last ? ' latest' : '') + (s && v === s.apk ? ' me' : '');
      return '<button type="button" class="' + cls + '" data-v="' + esc(v) + '">' + (last ? '<span class="vu-tip">Latest ' + esc(v) + '</span><span class="vu-tail"></span>' : '') +
        '<span class="vu-dot">' + (s && v === s.apk ? '<i></i>' : '') + '</span><span class="l">' + esc(v) + '</span></button>';
    }).join('');
    el.innerHTML = '<div class="vu-app"><h2>' + esc(NAMES[S.app] || 'Velo') + (latestLive ? '<span class="vu-badge">latest ' + esc(latestLive) + '</span>' : '') + '</h2>' +
      '<div class="vu-meta">' + list.length + ' version' + (list.length === 1 ? '' : 's') + ', oldest to newest</div>' +
      '<div class="vu-tl" id="vuTl">' + pts + '</div><div class="vu-det" id="vuDet"></div></div>';
    var tl = $('vuTl'), cur = tl && tl.querySelector('.vu-pt.sel');
    if (tl && cur) tl.scrollLeft = Math.max(0, cur.offsetLeft - tl.clientWidth / 2 + cur.offsetWidth / 2);
    paintDetail();
  }
  function paintDetail() {
    var det = $('vuDet'); if (!det) return;
    var v = S.sel, x = null, s = S.st;
    S.list.forEach(function (i) { if (i.version === v) x = i; });
    if (!x) { det.innerHTML = ''; return; }
    var pills = '';
    if (!x.local) pills += '<span class="vu-pill live">Released &#10003;</span>';
    if (s && v === s.apk) pills += '<span class="vu-pill me">Installed</span>';
    else if (s && v === s.ready) pills += '<span class="vu-pill wait">Downloaded</span>';
    else if (s && v === s.available) pills += '<span class="vu-pill wait">Available</span>';
    var rows = '<div class="vu-row"><span>Version <b>' + esc(v) + '</b></span>' + pills + '</div>';
    var meta = [];
    if (x.date) meta.push('<span>Released <b>' + esc(when(x.date)) + '</b></span>');
    if (x.size) meta.push('<span>Size <b>' + kb(x.size) + '</b></span>');
    if (meta.length) rows += '<div class="vu-row">' + meta.join('') + '</div>';
    var clean = (x.notes || '').split('\n').filter(function (ln) { return !/^\s*(#{1,3}\s*|\*\*)?(new things|what'?s new)\s*:?\s*(\*\*)?\s*$/i.test(ln); }).join('\n').trim();   // the screen has its own "New Things" heading
    var notes = clean ? mini(clean) : '<p class="vu-dim">' + (x.local ? 'No notes saved for the version on this phone.' : 'No notes for this version.') + '</p>';
    det.innerHTML = rows + '<div class="vu-md"><h4>New Things</h4>' + notes + '</div>';
  }
  function select(v) {
    if (!v || v === S.sel) return;
    S.sel = v; S.picked = true;
    var pts = document.querySelectorAll('#vuTl .vu-pt');
    for (var i = 0; i < pts.length; i++) pts[i].classList.toggle('sel', pts[i].getAttribute('data-v') === v);
    paintDetail();
  }
  function sigOf(st) { return st ? (st.releases || []).map(function (r) { return r.v + ':' + (r.notes || '').length; }).join(',') + '|' + st.apk : ''; }
  function takeStatus(repaintList) {
    S.st = status();
    if (!S.st) return;
    S.app = S.st.app || S.app;
    var sig = sigOf(S.st);
    if (repaintList || sig !== S.sig) {
      S.sig = sig;
      S.list = listFrom(S.st);
      if (!S.sel || !S.list.some(function (x) { return x.version === S.sel; }) || !S.picked) S.sel = S.list.length ? S.list[S.list.length - 1].version : '';
      paintApp();
    } else paintDetailPills();
    paintAct(); note(); showVersion();
  }
  function paintDetailPills() { paintDetail(); }

  // "Connecting To Server..." -> "Pulling Repositories..." -> "Done"
  function load(force) {
    var n = nat(), id = (load.id = (load.id || 0) + 1);
    if (!n) { say('Open App Updates inside the Velo app', 'bad'); return Promise.resolve(); }
    takeStatus(true);
    say('Connecting to Server...');
    var t0 = Date.now();
    var started = force ? n.updateCheckNow() : false;
    if (!force && (!S.st || !S.st.last || Date.now() - S.st.last > 10 * 60 * 1000)) started = n.updateCheckNow();
    return new Promise(function (resolve) {
      clearInterval(poll);
      poll = setInterval(function () {
        takeStatus(false);
        var busy = S.st && S.st.checking;
        if ((!busy && Date.now() - t0 > 900) || Date.now() - t0 > 90000) { clearInterval(poll); resolve(); }
      }, 700);
    }).then(function () {
      if (id !== load.id) return;
      takeStatus(true);
      say('Pulling Repositories...');
      return wait(700);
    }).then(function () {
      if (id !== load.id) return;
      takeStatus(true);
      var s = S.st, cnt = s && s.releases ? s.releases.length : 0;
      var failed = s && s.result && /could not reach|busy/i.test(s.result);
      if (failed && !cnt) say('Could not connect to the server', 'bad');
      else if (failed) say('No connection', 'bad', 'showing saved info');
      else say('Done', 'done', cnt + ' version' + (cnt === 1 ? '' : 's'));
    });
  }
  function refresh() {
    var btn = $('vuCheck');
    if (btn) btn.disabled = true;
    S.msg = '';
    load(true).then(function () { if (btn) btn.disabled = false; }, function () { if (btn) btn.disabled = false; });
  }
  function act(method) {
    var n = nat();
    if (!n || typeof n[method] !== 'function') return;
    S.msg = '';
    try { var r = n[method](); if (typeof r === 'string' && r) S.msg = r; } catch (e) { /* older app */ }
    takeStatus(false);
  }
  function open() {
    build();
    S.picked = false; S.msg = '';
    wrap.classList.add('show');
    load(false);
    clearInterval(tick);
    tick = setInterval(function () { if (wrap && wrap.classList.contains('show')) { var s = status(); if (s && (s.state === 'downloading' || s.state === 'installing' || s.state === 'ready' || s.state === 'available')) takeStatus(false); } }, 1500);
  }
  function close() { clearInterval(poll); clearInterval(tick); load.id = (load.id || 0) + 1; if (wrap) wrap.classList.remove('show'); var b = $('vuCheck'); if (b) b.disabled = false; }

  document.addEventListener('click', function (e) {
    var row = e.target.closest ? e.target.closest('#openUpdatesRow') : null;
    if (row) { e.preventDefault(); open(); }
  });
  // the "Velo update ready" notification opened the app: show App Updates
  window.veloCheckUpdateIntent = function () {
    var n = window.VeloAndroid;
    try { if (n && typeof n.takeOpenUpdates === 'function' && n.takeOpenUpdates()) open(); } catch (e) { /* older app */ }
  };
  document.addEventListener('DOMContentLoaded', showVersion);
  setTimeout(showVersion, 1500);
  setTimeout(window.veloCheckUpdateIntent, 2500);
  window.veloUpdates = { open: open, close: close, status: status };
})();
