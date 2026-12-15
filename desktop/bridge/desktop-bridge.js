/* =============================================================================
   VELO DESKTOP BRIDGE  (shared by the Velo Messenger + Velo Business Windows apps)

   Loaded as a plain <script> BEFORE app.js, and ONLY inside the Windows app (prepare-desktop.mjs
   puts it into the copied index.html).  Outside the app (window.__TAURI__ missing) it does nothing.

   What it adds inside the Windows window (Microsoft WebView2):
     1. Google sign-in   - Google blocks its sign-in pop-up inside embedded windows, so the app opens
                           your normal browser for it and gets the sign-in back (window.VeloNative.googleSignIn,
                           the same call the Android app makes - app.js turns it into a Firebase credential).
     2. Velo server      - calls to the Velo API go through the app itself (no browser cross-site limits).
     3. Notifications    - window.Notification shows Windows notifications.
     4. Windows details  - links open in the browser, "hidden" means "not the active window" (so alerts show
                           when Velo is behind another window), no browser menu / zoom / file-drop navigation.
   ========================================================================== */
(function () {
  'use strict';

  var T = window.__TAURI__;
  if (!T || !T.core || typeof T.core.invoke !== 'function') return;     // plain website: do nothing
  if (window.VeloNative) return;

  var invoke = T.core.invoke;
  var VELO = (window.VeloNative = { native: true, desktop: true, platform: 'windows', version: '1.0.0' });
  var API_BASE = window.VELO_API_BASE || 'https://ks-velo-api.vercel.app';

  function makeError(code, message) { var e = new Error(message); e.code = code; return e; }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }

  /* ---------------------------------------------------------------- 0) first paint: theme + warm start */
  (function warmStart() {
    try {
      var root = document.documentElement;
      root.classList.add('velo-native', 'velo-desktop');
      var th = lsGet('velo:theme') || 'system';
      var light = th === 'light' || (th === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
      if (light) root.classList.add('velo-light');
      if (lsGet('velo:warm') === '1') { window.VELO_WARM = true; root.classList.add('velo-warm'); }
      // first run on this PC: message alerts on, Enter sends (like every desktop messenger)
      if (lsGet('velo:browserNotifs') === null) lsSet('velo:browserNotifs', '1');
      if (lsGet('velo:enterSend') === null) lsSet('velo:enterSend', '1');
    } catch (e) { /* ignore */ }
  })();

  /* ---------------------------------------------------------------- 1) Google sign-in through the browser */
  function mapGoogleError(err) {
    var msg = String((err && (err.message || err)) || '');
    if (/cancel|closed|timed out|timeout/i.test(msg)) return makeError('auth/popup-closed-by-user', msg);
    if (/network|offline|unreachable/i.test(msg)) return makeError('auth/network-request-failed', msg);
    return makeError('auth/internal-error', msg || 'Google sign-in failed. Please try again.');
  }
  VELO.googleSignIn = function (opts) {
    opts = opts || {};
    return invoke('google_sign_in', { scopes: (opts.scopes || []).slice(), loginHint: opts.loginHint || null })
      .then(function (r) {
        if (!r || !r.idToken) throw makeError('auth/internal-error', 'Google did not return an ID token.');
        return { idToken: r.idToken, accessToken: r.accessToken || null };
      }, function (err) { throw mapGoogleError(err); });
  };
  VELO.googleSignOut = function () { return Promise.resolve(); };

  /* ---------------------------------------------------------------- 2) the Velo API, called by the app */
  (function apiThroughApp() {
    var realFetch = window.fetch ? window.fetch.bind(window) : null;
    if (!realFetch) return;
    window.fetch = function (input, init) {
      var url = (typeof input === 'string') ? input : (input && input.url) || '';
      if (url.indexOf(API_BASE + '/') !== 0) return realFetch(input, init);
      init = init || {};
      var headers = {};
      try { new Headers(init.headers || (typeof input !== 'string' && input.headers) || {}).forEach(function (v, k) { headers[k] = v; }); } catch (e) { /* ignore */ }
      var body = (init.body == null) ? null : (typeof init.body === 'string' ? init.body : String(init.body));
      return invoke('api_request', { url: url, method: String(init.method || 'GET').toUpperCase(), headers: headers, body: body })
        .then(function (r) {
          var empty = r.status === 204 || r.status === 205 || r.status === 304;
          return new Response(empty ? null : r.body, { status: r.status, headers: { 'Content-Type': r.contentType || 'application/json' } });
        }, function () { throw new TypeError('Failed to fetch'); });
    };
  })();

  /* ---------------------------------------------------------------- 3) Windows notifications */
  (function notifications() {
    function VeloNotification(title, opts) {
      opts = opts || {};
      this.title = String(title || '');
      this.body = String(opts.body || '');
      this.tag = opts.tag || '';
      this.onclick = null; this.onclose = null; this.onerror = null; this.onshow = null;
      try { invoke('notify', { title: this.title, body: this.body }).catch(function () { /* ignore */ }); } catch (e) { /* ignore */ }
    }
    VeloNotification.prototype.close = function () { /* Windows closes it by itself */ };
    VeloNotification.prototype.addEventListener = function () { /* clicks are handled by Windows */ };
    VeloNotification.permission = 'granted';
    VeloNotification.requestPermission = function (cb) { if (typeof cb === 'function') cb('granted'); return Promise.resolve('granted'); };
    try { window.Notification = VeloNotification; } catch (e) { /* ignore */ }
  })();

  /* ---------------------------------------------------------------- 4) Windows details */
  // "hidden" = this window is minimised, in the tray, or not the active window -> alerts show, read ticks wait
  (function activeWindowMeansVisible() {
    try {
      var proto = Document.prototype;
      var realHidden = Object.getOwnPropertyDescriptor(proto, 'hidden').get;
      var focused = function () { try { return document.hasFocus(); } catch (e) { return true; } };
      Object.defineProperty(document, 'hidden', { configurable: true, get: function () { return !!realHidden.call(document) || !focused(); } });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: function () { return (!!realHidden.call(document) || !focused()) ? 'hidden' : 'visible'; } });
      var ping = function () { try { document.dispatchEvent(new Event('visibilitychange')); } catch (e) { /* ignore */ } };
      window.addEventListener('focus', ping); window.addEventListener('blur', ping);
    } catch (e) { /* ignore */ }
  })();

  // web links open in the normal browser
  (function externalLinks() {
    function external(u) {
      try { var x = new URL(u, location.href); return (/^(https?:|mailto:)$/.test(x.protocol)) && x.origin !== location.origin; } catch (e) { return false; }
    }
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a || a.hasAttribute('download')) return;
      if (external(a.href)) { e.preventDefault(); invoke('open_url', { url: a.href }).catch(function () { /* ignore */ }); }
    }, true);
    var realOpen = window.open;
    window.open = function (u) {
      if (u && external(String(u))) { invoke('open_url', { url: String(u) }).catch(function () { /* ignore */ }); return null; }
      return realOpen ? realOpen.apply(window, arguments) : null;
    };
  })();

  // no browser right-click menu (text fields keep Copy / Paste), no page zoom, dropped files never navigate the window
  (function desktopFeel() {
    document.addEventListener('contextmenu', function (e) {
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
    });
    window.addEventListener('wheel', function (e) { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
    window.addEventListener('keydown', function (e) {
      if (e.ctrlKey && (e.key === '+' || e.key === '-' || e.key === '=' || e.key === '0')) e.preventDefault();
    });
    ['dragover', 'drop'].forEach(function (n) { window.addEventListener(n, function (e) { e.preventDefault(); }); });
  })();

  // tell the app the page is up (it hides the native splash window and shows the window)
  window.addEventListener('DOMContentLoaded', function () {
    try { document.body.classList.add('desktop-app'); } catch (e) { /* ignore */ }
    try { invoke('page_ready').catch(function () { /* ignore */ }); } catch (e) { /* ignore */ }
  });
})();
