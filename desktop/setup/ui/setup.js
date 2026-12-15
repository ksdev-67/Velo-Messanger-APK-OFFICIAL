/* Velo Setup screens. Talks to the Rust side through window.__TAURI__ (commands in src/main.rs). */
(function () {
  'use strict';
  var B = window.VELO_BRAND || { title: 'Velo', short: '', version: '1.0.0', business: false, filePrefix: 'Velo' };
  var T = window.__TAURI__ || {};
  var invoke = T.core && T.core.invoke ? T.core.invoke : function () { return Promise.reject('no bridge'); };
  var $ = function (id) { return document.getElementById(id); };

  var ICON = {
    user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c.8-4 4-5.6 7.5-5.6s6.7 1.6 7.5 5.6"/></svg>',
    panes: '<svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M10 4.5v15"/></svg>',
    bell: '<svg viewBox="0 0 24 24"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15L6 16.5z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
    moon: '<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/></svg>',
    brief: '<svg viewBox="0 0 24 24"><rect x="3" y="7.5" width="18" height="12" rx="3"/><path d="M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5M3 13h18"/></svg>',
    shield: '<svg viewBox="0 0 24 24"><path d="M12 3.5l7 2.8v5.2c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6.3l7-2.8z"/><path d="M9 12l2.2 2.2L15.2 10"/></svg>',
    tray: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2.5"/><path d="M8 20.5h8M12 17v3.5"/></svg>',
    globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5z"/></svg>'
  };

  var info = { mode: 'install', installDir: '', installedVersion: null, appMb: 0 };
  var wizard = ['welcome', 'features', 'notes', 'install'];
  var stepNames = ['Welcome', 'What you get', 'Good to know', 'Install'];
  var idx = 0;          // current wizard step
  var view = 'welcome'; // visible page name
  var busy = false;

  /* ---------------------------------------------------------------- text for each brand */
  function fill() {
    document.title = B.title + ' Setup';
    $('bName').textContent = B.title;
    $('bVer').textContent = 'Version ' + B.version;
    $('wTitle').textContent = 'Welcome to ' + B.title;
    $('wLead').textContent = B.business
      ? 'Run your business chats from your PC. Talk to customers and your team, sort chats with labels and keep everything in step with your phone.'
      : 'Chat with the people you love, right from your PC. Fast, private and beautiful - the same Velo you already use on your phone.';
    var ticks = B.business
      ? ['Sign in with the same Velo ID and phone number', 'Business tab, labels and assigned chats', 'Windows notifications for new messages']
      : ['Sign in with the same Velo ID and phone number', 'All your chats, status and channels', 'Windows notifications for new messages'];
    $('wTicks').innerHTML = ticks.map(function (t) { return '<li>' + t + '</li>'; }).join('');

    var cards = [
      ['user', 'Same account', 'Sign in with your Velo ID, phone number and Google - just like on your phone.'],
      ['panes', 'Made for a big screen', 'Your chat list on the left, the open chat on the right.'],
      B.business ? ['brief', 'Business tools', 'Labels, assigned chats and your Business tab, all in one window.'] : ['moon', 'Light and dark', 'Follows the theme you choose, with the same glass look.'],
      ['bell', 'Notifications', 'Windows notifications for new messages while Velo is open or in the tray.']
    ];
    $('cards').innerHTML = cards.map(function (c) {
      return '<div class="card"><div class="ic">' + ICON[c[0]] + '</div><b>' + c[1] + '</b><span>' + c[2] + '</span></div>';
    }).join('');

    var notes = [
      ['shield', '<b>Just for you.</b> It installs in your own user folder, so no administrator password is needed.'],
      ['tray', '<b>Stays next to the clock.</b> Closing the window keeps Velo running in the tray so you still get messages. Right-click the tray icon and choose Quit to close it fully.'],
      ['globe', '<b>Google sign-in opens your browser.</b> Finish there, then come back to Velo.']
    ];
    $('notes').innerHTML = notes.map(function (n) {
      return '<li><div class="ic">' + ICON[n[0]] + '</div><div>' + n[1] + '</div></li>';
    }).join('');

    $('steps').innerHTML = stepNames.map(function (n, i) { return '<li data-i="' + i + '"><i>' + (i + 1) + '</i>' + n + '</li>'; }).join('');
    $('eLog').textContent = '%TEMP%\\' + B.filePrefix + '-setup.log';
    $('cTitle').textContent = 'Remove ' + B.title + '?';
  }

  /* ---------------------------------------------------------------- showing things */
  function showPage(name) {
    view = name;
    Array.prototype.forEach.call(document.querySelectorAll('.page'), function (p) {
      var on = p.getAttribute('data-page') === name;
      p.classList.toggle('show', on);
    });
    var wi = wizard.indexOf(name);
    Array.prototype.forEach.call(document.querySelectorAll('#steps li'), function (li) {
      var i = +li.getAttribute('data-i');
      var atEnd = wi < 0 && info.mode === 'install' && name !== 'error';
      li.className = (atEnd ? (i === wizard.length - 1 ? 'on' : 'done') : (wi < 0 ? '' : (i === wi ? 'on' : (i < wi ? 'done' : ''))));
    });
    $('steps').style.visibility = info.mode === 'uninstall' ? 'hidden' : 'visible';
    buttons();
  }

  function buttons() {
    var back = $('btnBack'), sec = $('btnSecondary'), next = $('btnNext'), close = $('btnClose');
    back.hidden = true; sec.hidden = true; next.hidden = false; next.disabled = false; next.classList.remove('big');
    $('foot').style.visibility = 'visible';
    close.hidden = false;
    if (view === 'progress') {
      $('foot').style.visibility = 'hidden'; close.hidden = true; return;
    }
    if (view === 'done') {
      sec.hidden = false; sec.textContent = 'Close';
      if (info.mode === 'uninstall') { next.hidden = true; } else { next.textContent = 'Open ' + B.title; }
      return;
    }
    if (view === 'error') {
      sec.hidden = false; sec.textContent = 'Close'; next.textContent = 'Try again'; return;
    }
    if (view === 'confirm') {
      sec.hidden = false; sec.textContent = 'Cancel'; next.textContent = 'Remove'; return;
    }
    back.hidden = idx === 0;
    if (view === 'install') { next.textContent = 'Install The App'; next.classList.add('big'); }
    else { next.textContent = 'Next'; }
  }

  function go(i) {
    idx = Math.max(0, Math.min(wizard.length - 1, i));
    showPage(wizard[idx]);
  }

  /* ---------------------------------------------------------------- actions */
  function setProgress(pct, text) {
    $('fill').style.width = pct + '%';
    $('pct').textContent = Math.round(pct) + '%';
    if (text) $('pText').textContent = text;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function runJob(kind) {
    if (busy) return;
    busy = true;
    var removing = kind === 'uninstall';
    $('pTitle').textContent = (removing ? 'Removing ' : 'Installing ') + B.title;
    setProgress(0, 'Getting ready');
    showPage('progress');
    var started = Date.now();
    var job = removing ? invoke('uninstall', { deleteData: $('optData').checked }) : invoke('install', { desktopShortcut: $('optDesktop').checked });
    job.then(function () {
      var wait = Math.max(0, 1200 - (Date.now() - started));
      return sleep(wait);
    }).then(function () {
      setProgress(100, 'Done');
      return sleep(250);
    }).then(function () {
      busy = false;
      if (removing) {
        $('dTitle').textContent = B.title + ' was removed';
        $('dText').textContent = 'Thanks for using Velo. You can install it again any time.';
      } else {
        $('dTitle').textContent = B.title + ' is ready';
        $('dText').textContent = 'Find it on your Desktop and in the Start menu. Sign in with the same account you use on your phone.';
      }
      showPage('done');
    }).catch(function (e) {
      busy = false;
      $('eText').textContent = typeof e === 'string' ? e : (e && e.message) || 'Something went wrong.';
      showPage('error');
    });
  }

  function closeSetup() { if (!busy) invoke('finish').catch(function () {}); }

  function onNext() {
    if (view === 'install') return runJob('install');
    if (view === 'confirm') return runJob('uninstall');
    if (view === 'error') { return info.mode === 'uninstall' ? showPage('confirm') : go(wizard.length - 1); }
    if (view === 'done') { invoke('launch_app').catch(function () {}).then(closeSetup); return; }
    go(idx + 1);
  }

  /* ---------------------------------------------------------------- start */
  function init() {
    fill();
    $('btnNext').addEventListener('click', onNext);
    $('btnBack').addEventListener('click', function () { go(idx - 1); });
    $('btnSecondary').addEventListener('click', closeSetup);
    $('btnClose').addEventListener('click', closeSetup);
    $('btnMin').addEventListener('click', function () {
      try { T.window.getCurrentWindow().minimize(); } catch (e) {}
    });
    Array.prototype.forEach.call(document.querySelectorAll('a[data-url]'), function (a) {
      a.addEventListener('click', function (ev) { ev.preventDefault(); invoke('open_url', { url: B[a.getAttribute('data-url')] }).catch(function () {}); });
    });
    document.addEventListener('keydown', function (ev) {
      if (busy) return;
      if (ev.key === 'Enter' && !$('btnNext').hidden && document.activeElement && document.activeElement.tagName !== 'A') { ev.preventDefault(); onNext(); }
      if (ev.key === 'Escape') closeSetup();
    });
    document.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    if (T.event && T.event.listen) {
      T.event.listen('progress', function (e) { setProgress(e.payload.pct, e.payload.text); });
    }
    invoke('get_info').then(function (i) { info = i; }).catch(function () {}).then(function () {
      $('sApp').textContent = B.title + ' ' + B.version;
      $('sDir').textContent = info.installDir || '';
      $('sSize').textContent = info.appMb ? 'About ' + Math.max(1, Math.round(info.appMb)) + ' MB' : 'Small';
      $('iHint').textContent = info.installedVersion
        ? B.title + ' ' + info.installedVersion + ' is already on this PC. It will be replaced; your account and chats are not touched.'
        : 'It takes a few seconds and needs no restart.';
      if (info.mode === 'uninstall') { showPage('confirm'); } else { go(0); }
      document.body.setAttribute('data-ready', '1');
      invoke('ui_ready').catch(function () {});
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
