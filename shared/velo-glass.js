/* velo-glass.js - Liquid Glass behaviour that needs no app data:
     1) (press feedback lives in velo-glass.css)  2) bottom tab bar: sliding pill, icon bounce, page glide
     3) window.veloThemeSwitch(apply): glowing bubble that reveals the other theme (Dark | Light)           */
(function () {
  'use strict';
  var doc = document;
  var ptr = { x: 0, y: 0, t: 0 };
  var reduce = function () { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); };

  /* ---- last touch position (the theme bubble grows from here) ------------------------------------- */
  doc.addEventListener('pointerdown', function (e) { ptr.x = e.clientX; ptr.y = e.clientY; ptr.t = Date.now(); }, true);

  /* ---- 1) press feedback: pure CSS (velo-glass.css), one animation per touch - nothing to do here -------- */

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
    // Watch only the screens and the bottom-bar buttons (their class says which tab is open), not every element
    // of every chat - a subtree watch ran this check for each bubble that changed and slowed busy chats down.
    var mo = new MutationObserver(schedule);
    var targets = [].slice.call(doc.querySelectorAll('.screens > .screen, .bottom-nav .nav-btn'));
    if (!targets.length) targets = [doc.querySelector('.screens') || doc.body];
    targets.forEach(function (t) { mo.observe(t, { attributes: true, attributeFilter: ['class'] }); });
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
