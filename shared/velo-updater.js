/* =============================================================================
   velo-updater.js  -  Settings > App Updates, the "New update of Velo available" banner and the 14 second countdown.

   Velo updates by FILES, never by APK. The app reads the releases of the Velo-Updates repository on GitHub (see VeloUpdater.java / VeloRelease.java).
   A release for this app is one whose tag or title says Messenger / Business; its TITLE is the version, its description is the "New Things",
   and the files attached to it (app.js, index.html, velo-glass.css ...) are the ONLY files that change - every other file stays as it is.
   The files are saved quietly. When the release is due (at once, or at the time written in update.json / "Update at:" in the description)
   Velo shows a notification "New update of Velo available" and switches to the new files 14 seconds later.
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
    var st = status(), v = st ? (st.version || st.apk) : '';
    if (!v) { var n = window.VeloAndroid; if (n && typeof n.getWebVersion === 'function') { try { v = n.getWebVersion(); } catch (e) { return; } } }
    if (!v) return;
    var els = document.querySelectorAll('.about-ver');
    for (var i = 0; i < els.length; i++) els[i].textContent = 'Version ' + v;
    var sub = document.getElementById('vuRowSub');
    if (sub) sub.textContent = !st ? 'Version ' + v : st.state === 'applying' ? 'Updating to version ' + st.applyVer + '...' : st.heldVer && st.heldAt ? 'Version ' + st.heldVer + ' starts ' + fmtAt(st.heldAt) : st.canNow ? 'Version ' + st.nowVer + ' is ready' : 'Version ' + v + ' - you have the latest version';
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
  function fmtAt(ms) { var d = new Date(ms); return isNaN(d) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }); }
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
      '<p class="vu-foot">Velo updates itself with small files, never with an APK. It looks for a new version when you open the app and every few hours, saves the new files quietly, shows <b>New update of Velo available</b> and switches to them 14 seconds later. Files that did not change stay exactly as they are. A call is never cut.</p></div>';
    host.appendChild(wrap);
    wrap.addEventListener('click', function (e) {
      var t = e.target;
      if (t === wrap || (t.closest && t.closest('.vu-x'))) { close(); return; }
      var pt = t.closest ? t.closest('.vu-pt') : null;
      if (pt) { select(pt.getAttribute('data-v')); return; }
      if (t.closest && t.closest('#vuCheck')) { refresh(); return; }
      if (t.closest && t.closest('#vuApply')) { act('updateApplyNow'); }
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
    var list = ((st && st.releases) || []).filter(function (r) { return !st.apk || cmp(r.v, st.apk) > 0; }).map(function (r) { return { version: r.v, notes: r.notes || '', date: r.date || '', files: r.files || [], at: r.at || 0, needs: r.needs || '' }; });
    var seen = {};
    list.forEach(function (x) { seen[x.version] = 1; });
    if (st && st.apk && pv(st.apk) && !seen[st.apk]) list.push({ version: st.apk, local: true, notes: '', date: '', files: [], at: 0, needs: '' });   // the version that came with the app is always on the line
    list.sort(function (a, b) { return cmp(a.version, b.version); });
    return list;
  }
  function paintAct() {
    var el = $('vuAct'); if (!el) return;
    var s = S.st;
    if (!s) { el.innerHTML = ''; return; }
    var html = '';
    if (s.state === 'applying') {
      var left = Math.max(0, Math.ceil((s.applyAt - Date.now()) / 1000));
      html = '<div class="vu-act"><div class="vu-act-t">' + (left > 0 ? 'Updating to version ' + esc(s.applyVer) + ' in ' + left + 's' : 'Updating to version ' + esc(s.applyVer) + '...') + '</div><div class="vu-act-s">' + (left > 0 ? 'Velo switches to the new files by itself.' : 'If a call is going on, Velo waits until it is over.') + '</div><div class="vu-bar"><i style="width:' + Math.max(4, Math.min(100, Math.round((1 - left / 14) * 100))) + '%"></i></div></div>';
    } else if (s.state === 'saving') {
      html = '<div class="vu-act"><div class="vu-act-t">Saving the update files... ' + (s.progress || 0) + '%</div><div class="vu-bar"><i style="width:' + Math.max(3, s.progress || 0) + '%"></i></div></div>';
    } else if (s.heldVer && s.state === 'scheduled') {
      html = '<div class="vu-act ok"><div class="vu-act-t">Version ' + esc(s.heldVer) + ' is saved</div><div class="vu-act-s">' + (s.heldAt ? 'It starts ' + esc(fmtAt(s.heldAt)) + '. Velo shows a notification first, then updates 14 seconds later.' : 'Its start time could not be read, so it waits.') + '</div>' +
        (s.canNow ? '<button type="button" class="vu-btn" id="vuApply">Update now</button>' : '') + '</div>';
    } else if (s.canNow) {
      html = '<div class="vu-act ok"><div class="vu-act-t">Version ' + esc(s.nowVer) + ' is ready</div><div class="vu-act-s">Velo updates by itself in a moment.</div><button type="button" class="vu-btn" id="vuApply">Update now</button></div>';
    } else if (s.state === 'needsapk') {
      html = '<div class="vu-act"><div class="vu-act-t">Version ' + esc(s.blockedVer) + ' needs a newer Velo app</div><div class="vu-act-s">It needs app version ' + esc(s.blockedNeeds) + ' or newer, which has to be installed once by hand.</div></div>';
    } else if (s.state === 'idle' && s.last) {
      html = '<div class="vu-act ok"><div class="vu-act-t">You have the latest version (' + esc(s.version || s.apk) + ')</div></div>';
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
      var cls = 'vu-pt' + (v === S.sel ? ' sel' : '') + (last ? ' latest' : '') + (s && v === (s.version || s.apk) ? ' me' : '');
      return '<button type="button" class="' + cls + '" data-v="' + esc(v) + '">' + (last ? '<span class="vu-tip">Latest ' + esc(v) + '</span><span class="vu-tail"></span>' : '') +
        '<span class="vu-dot">' + (s && v === (s.version || s.apk) ? '<i></i>' : '') + '</span><span class="l">' + esc(v) + '</span></button>';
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
    if (s && v === (s.version || s.apk)) pills += '<span class="vu-pill me">In use</span>';
    else if (s && s.state === 'applying' && v === s.applyVer) pills += '<span class="vu-pill wait">Updating</span>';
    else if (s && s.heldVer === v) pills += '<span class="vu-pill wait">Scheduled</span>';
    else if (s && s.nowVer === v) pills += '<span class="vu-pill wait">Ready</span>';
    var rows = '<div class="vu-row"><span>Version <b>' + esc(v) + '</b></span>' + pills + '</div>';
    var meta = [];
    if (x.date) meta.push('<span>Released <b>' + esc(when(x.date)) + '</b></span>');
    if (x.at) meta.push('<span>Starts <b>' + esc(fmtAt(x.at)) + '</b></span>');
    if (x.needs) meta.push('<span>Needs app <b>' + esc(x.needs) + '</b></span>');
    if (meta.length) rows += '<div class="vu-row">' + meta.join('') + '</div>';
    var clean = (x.notes || '').split('\n').filter(function (ln) { return !/^\s*(#{1,3}\s*|\*\*)?(new things|what'?s new)\s*:?\s*(\*\*)?\s*$/i.test(ln); }).join('\n').trim();   // the screen has its own "New Things" heading
    var notes = clean ? mini(clean) : '<p class="vu-dim">' + (x.local ? 'The version that came with the app.' : 'No notes for this version.') + '</p>';
    var files = x.files && x.files.length ? '<div class="vu-md"><h4>Changed files</h4><p>' + x.files.map(function (f) { return '<code>' + esc(f) + '</code>'; }).join(' ') + '</p></div>' : '';
    det.innerHTML = rows + '<div class="vu-md"><h4>New Things</h4>' + notes + '</div>' + files;
  }
  function select(v) {
    if (!v || v === S.sel) return;
    S.sel = v; S.picked = true;
    var pts = document.querySelectorAll('#vuTl .vu-pt');
    for (var i = 0; i < pts.length; i++) pts[i].classList.toggle('sel', pts[i].getAttribute('data-v') === v);
    paintDetail();
  }
  function sigOf(st) { return st ? (st.releases || []).map(function (r) { return r.v + ':' + (r.notes || '').length + ':' + (r.files || []).length + ':' + (r.at || 0); }).join(',') + '|' + st.apk + '|' + st.version : ''; }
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
        var busy = S.st && (S.st.checking || S.st.saving);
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
    tick = setInterval(function () { if (wrap && wrap.classList.contains('show')) { var s = status(); if (s && (s.state === 'saving' || s.state === 'applying' || s.state === 'scheduled' || s.canNow)) takeStatus(false); } }, 1000);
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

  // ---- 5. "New update of Velo available" + the 14 second countdown (the phone also shows a notification)
  var banner = null, bannerTimer = null;
  function showBanner(title, sub, cls) {
    if (!banner) {
      banner = document.createElement('button');
      banner.type = 'button';
      banner.id = 'veloUpdBanner';
      banner.className = 'vu-banner';
      banner.innerHTML = '<span class="vb-ic"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/></svg></span><span class="vb-tx"><b></b><small></small></span><i class="vb-bar"><u></u></i>';
      banner.addEventListener('click', function () { open(); });
      document.body.appendChild(banner);
    }
    banner.className = 'vu-banner show' + (cls ? ' ' + cls : '');
    banner.querySelector('b').textContent = title;
    banner.querySelector('small').textContent = sub;
  }
  function hideBanner() { clearInterval(bannerTimer); if (banner) banner.classList.remove('show'); }
  window.veloUpdateSoon = function (o) {
    if (!o || !o.at) return;
    var at = +o.at, total = 14000;
    clearInterval(bannerTimer);
    function paint() {
      var left = Math.max(0, Math.ceil((at - Date.now()) / 1000));
      showBanner('New update of Velo available', left > 0 ? 'Version ' + (o.v || '') + ' - updating in ' + left + 's' : 'Updating to version ' + (o.v || '') + '...');
      var bar = banner && banner.querySelector('.vb-bar u');
      if (bar) bar.style.width = Math.max(3, Math.min(100, Math.round((1 - (at - Date.now()) / total) * 100))) + '%';
      if (Date.now() > at + 90000) hideBanner();          // the page normally reloads before this
    }
    paint();
    bannerTimer = setInterval(paint, 250);
  };
  window.veloUpdateWait = function () { clearInterval(bannerTimer); showBanner('Velo update is ready', 'Waiting for your call to end...'); };
  // the page was opened during the 14 seconds
  setTimeout(function () { var s = status(); if (s && s.state === 'applying' && s.applyAt > Date.now() - 1000) window.veloUpdateSoon({ v: s.applyVer, at: s.applyAt }); }, 1200);
  // the page just started with new files: say so once, and tell the app the new files work (otherwise it puts the old ones back)
  setTimeout(function () {
    var n = window.VeloAndroid;
    try { var v = n && typeof n.takeJustUpdated === 'function' ? n.takeJustUpdated() : ''; if (v) { showBanner('Velo is updated', 'Now on version ' + v, 'done'); setTimeout(hideBanner, 4500); } } catch (e) { /* older app */ }
  }, 1800);
  (function confirmBoot(tries) {
    var n = window.VeloAndroid;
    if (!n || typeof n.updateBooted !== 'function') return;
    setTimeout(function () {
      if (window.__veloBooted) { try { n.updateBooted(); } catch (e) { /* older app */ } }
      else if (tries < 12) confirmBoot(tries + 1);
    }, 5000);
  })(0);
  window.veloUpdates = { open: open, close: close, status: status };
})();
