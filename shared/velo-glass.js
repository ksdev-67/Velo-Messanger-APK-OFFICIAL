/* velo-glass.js - Liquid Glass behaviour that needs no app data:
     1) press feedback on every touch            2) bottom tab bar: sliding pill, icon bounce, page glide
     3) window.veloThemeSwitch(apply): glowing bubble that reveals the other theme (Dark | Light)           */
(function () {
  'use strict';
  var doc = document;
  var ptr = { x: 0, y: 0, t: 0 };
  var reduce = function () { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); };

  /* ---- last touch position (the theme bubble grows from here) ------------------------------------- */
  doc.addEventListener('pointerdown', function (e) { ptr.x = e.clientX; ptr.y = e.clientY; ptr.t = Date.now(); }, true);

  /* ---- 1) press feedback ------------------------------------------------------------------------- */
  var TAP = 'button, [role="button"], .btn, .nav-btn, .icon-btn, .fab, .fchip, .biz-chip, .chat-row, .call-row, .status-row, .channel-row, .starred-row, ' +
            '.action-row, .info-row, .drawer-item, .sheet-item, .fi, .hicons > span, .topbar .actions > span, .back, .acts > span, .rxp-e, .ac-tab, .app-icon-badge';
  var NO = 'input, textarea, select, .switch, .switch *, #sendMsgBtn, .modal-wrap, .overlay, .bubble-row';
  function tapOf(el) {
    if (!el || !el.closest) return null;
    var t = el.closest(TAP);
    if (!t || t.disabled || t.getAttribute('aria-disabled') === 'true') return null;
    if (t.matches(NO) || el.closest('.switch')) return null;
    return t;
  }
  doc.addEventListener('pointerdown', function (e) {
    if (reduce()) return;
    var t = tapOf(e.target); if (!t) return;
    var cls = (t.offsetWidth > 220 || t.offsetHeight > 64) ? 'vgl-tap-soft' : 'vgl-tap';
    t.classList.remove('vgl-tap', 'vgl-tap-soft');
    void t.offsetWidth;                                   // restart the animation on a quick second tap
    t.classList.add(cls);
    var done = function () { t.classList.remove(cls); t.removeEventListener('animationend', done); };
    t.addEventListener('animationend', done);
    setTimeout(done, 520);
  }, true);

  /* ---- 2) bottom tab bar ------------------------------------------------------------------------- */
  var lastIdx = -1, lastScreen = null;
  function place(nav, pill, btn, animate) {
    if (!btn) return;
    if (!animate) { pill.style.transition = 'none'; }
    pill.style.width = btn.offsetWidth + 'px';
    pill.style.transform = 'translateX(' + btn.offsetLeft + 'px)';
    if (!animate) { void pill.offsetWidth; pill.style.transition = ''; }
  }
  function tabbed() {
    var scr = doc.querySelector('.screen.active');
    if (!scr) return;
    var nav = null;
    for (var i = 0; i < scr.children.length; i++) if (scr.children[i].classList && scr.children[i].classList.contains('bottom-nav')) { nav = scr.children[i]; break; }
    if (!nav) { lastScreen = null; lastIdx = -1; return; }
    var btns = [].slice.call(nav.querySelectorAll('.nav-btn'));
    var idx = -1;
    btns.forEach(function (b, k) { if (b.classList.contains('active')) idx = k; });
    if (idx < 0) return;
    var pill = nav.querySelector('.vgl-pill');
    if (!pill) { pill = doc.createElement('i'); pill.className = 'vgl-pill'; nav.insertBefore(pill, nav.firstChild); }
    nav.classList.add('vgl-has-pill');
    var switching = lastScreen && lastScreen !== scr && lastIdx >= 0 && idx !== lastIdx && !reduce();
    if (switching) {
      place(nav, pill, btns[lastIdx], false);             // start under the tab you came from ...
      void pill.offsetWidth;
      place(nav, pill, btns[idx], true);                  // ... and glide to the new one
      var b = btns[idx];
      b.classList.remove('vgl-navpop'); void b.offsetWidth; b.classList.add('vgl-navpop');
      setTimeout(function () { b.classList.remove('vgl-navpop'); }, 650);
      var dir = idx > lastIdx ? 'vgl-tab-r' : 'vgl-tab-l';
      scr.classList.remove('vgl-tab-r', 'vgl-tab-l'); void scr.offsetWidth; scr.classList.add(dir);
      setTimeout(function () { scr.classList.remove(dir); }, 700);
    } else {
      place(nav, pill, btns[idx], false);
    }
    lastIdx = idx; lastScreen = scr;
  }
  var tabTimer = 0;
  function schedule() { cancelAnimationFrame(tabTimer); tabTimer = requestAnimationFrame(tabbed); }
  function startObserving() {
    var root = doc.querySelector('.screens') || doc.body;
    new MutationObserver(schedule).observe(root, { attributes: true, subtree: true, attributeFilter: ['class'] });
    window.addEventListener('resize', schedule);
    schedule();
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', startObserving); else startObserving();

  /* ---- 3) theme switch: glowing bubble ------------------------------------------------------------ */
  function mk(cls, name, cx, cy, s) {
    var d = doc.createElement('div');
    d.className = 'vgl-bub ' + cls;
    d.style.left = (cx - s / 2) + 'px'; d.style.top = (cy - s / 2) + 'px'; d.style.width = s + 'px'; d.style.height = s + 'px';
    if (name) d.style.viewTransitionName = name;
    doc.body.appendChild(d);
    return d;
  }
  function size(d, cx, cy, s) { d.style.left = (cx - s / 2) + 'px'; d.style.top = (cy - s / 2) + 'px'; d.style.width = s + 'px'; d.style.height = s + 'px'; }
  function glow(list) {
    var light = doc.body.getAttribute('data-eff') === 'light';
    var g = light ? 'rgba(110,160,255,.55)' : 'rgba(70,120,255,.68)', r = light ? 'rgba(255,255,255,.96)' : 'rgba(170,205,255,.92)';
    list.forEach(function (e) { e.style.setProperty('--vgl-glow', g); e.style.setProperty('--vgl-rim', r); });
  }
  window.veloThemeSwitch = function (apply) {
    var body = doc.body;
    var fresh = Date.now() - ptr.t < 2500;               // only when the person just touched something (not at start-up)
    if (!body.getAttribute('data-eff') || reduce() || !fresh) { apply(); return; }
    var W = window.innerWidth, H = window.innerHeight, x = ptr.x || W - 40, y = ptr.y || 40;
    var R = Math.hypot(Math.max(x, W - x), Math.max(y, H - y)) + 30;
    var els = [];
    try {
      if (!doc.startViewTransition) throw new Error('no view transitions');
      var ring = mk('ring', 'vglring', x, y, 8); els.push(ring);
      var dots = [];
      for (var i = 0; i < 6; i++) {
        var a = (i / 6) * Math.PI * 2 + Math.random() * 0.8, dist = 70 + Math.random() * 160, s = 14 + Math.random() * 22;
        var cx = Math.min(W - 10, Math.max(10, x + Math.cos(a) * dist)), cy = Math.min(H - 10, Math.max(10, y + Math.sin(a) * dist));
        var d = mk('dot', 'vglb' + i, x, y, 6); els.push(d); dots.push({ el: d, cx: cx, cy: cy, s: s });
      }
      var t = doc.startViewTransition(function () {
        apply();
        glow(els);
        size(ring, x, y, 2 * R);
        dots.forEach(function (q) { size(q.el, q.cx, q.cy, q.s); });
      });
      t.ready.then(function () {
        doc.documentElement.animate(
          { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + R + 'px at ' + x + 'px ' + y + 'px)'] },
          { duration: 780, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' });
      }).catch(function () {});
      var clean = function () { els.forEach(function (e) { if (e.parentNode) e.parentNode.removeChild(e); }); };
      t.finished.then(clean, clean);
      setTimeout(clean, 2500);
    } catch (e) {
      els.forEach(function (e2) { if (e2.parentNode) e2.parentNode.removeChild(e2); });
      apply();
      var fb = mk('ring fall', '', x, y, 2 * R); fb.style.viewTransitionName = ''; glow([fb]);
      setTimeout(function () { if (fb.parentNode) fb.parentNode.removeChild(fb); }, 900);
    }
  };
})();
