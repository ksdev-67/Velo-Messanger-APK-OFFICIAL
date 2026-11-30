/* =============================================================================
   Velo sounds  -  window.VeloSound   (shared/velo-sounds.js, copied into www/ by prepare-web.mjs)

   Plays Velo's own soft chime set inside the app: message sent, message received, incoming-call
   ringtone, outgoing "calling" tone, call connected, call ended.  It works online and offline
   (the files are inside the app).  Messages that arrive while the app is closed use the same
   sounds through the Android notification channels (res/raw).

   Switch off in  Settings > Notifications > Sounds  (localStorage 'velo:toggleSounds' = '0').
   ========================================================================== */
(function () {
  'use strict';
  var BASE = 'sounds/';
  var FILES = {
    send: 'velo_send.wav', receive: 'velo_receive.wav', ringtone: 'velo_ringtone.wav',
    ringback: 'velo_ringback.wav', call_connect: 'velo_call_connect.wav', call_end: 'velo_call_end.wav'
  };
  var VOLUME = { send: 0.75, receive: 0.95, ringtone: 1, ringback: 0.7, call_connect: 0.85, call_end: 0.8 };

  var ctx = null, buffers = {}, loading = {}, pool = {}, ringEl = null, ringVibe = null;

  function enabled() { try { return localStorage.getItem('velo:toggleSounds') !== '0'; } catch (e) { return true; } }
  function getCtx() {
    if (ctx) return ctx;
    try { var C = window.AudioContext || window.webkitAudioContext; if (C) ctx = new C(); } catch (e) { ctx = null; }
    return ctx;
  }
  function load(name) {
    var c = getCtx();
    if (!c || buffers[name] || loading[name] || !FILES[name]) return;
    loading[name] = true;
    try {
      fetch(BASE + FILES[name]).then(function (r) { return r.arrayBuffer(); }).then(function (ab) {
        var ok = function (buf) { buffers[name] = buf; loading[name] = false; };
        var bad = function () { loading[name] = false; };
        var p = c.decodeAudioData(ab, ok, bad);
        if (p && p.then) p.then(ok, bad);
      }).catch(function () { loading[name] = false; });
    } catch (e) { loading[name] = false; }
  }
  function preload() { ['send', 'receive', 'call_connect', 'call_end'].forEach(load); }
  function unlock() {
    var c = getCtx();
    try { if (c && c.state === 'suspended') c.resume(); } catch (e) { /* ignore */ }
    preload();
  }
  ['pointerdown', 'touchstart', 'keydown', 'click'].forEach(function (ev) {
    window.addEventListener(ev, function once() { unlock(); window.removeEventListener(ev, once, true); }, true);
  });
  setTimeout(preload, 1200);

  function htmlAudio(name, vol) {
    try {
      var a = pool[name] || (pool[name] = new Audio(BASE + FILES[name]));
      a.volume = Math.max(0, Math.min(1, vol));
      try { a.currentTime = 0; } catch (e) { /* ignore */ }
      var p = a.play(); if (p && p.catch) p.catch(function () { /* blocked: stay silent */ });
    } catch (e) { /* ignore */ }
  }

  function play(name, opts) {
    if (!enabled() || !FILES[name]) return;
    var vol = (VOLUME[name] || 0.8) * ((opts && typeof opts.volume === 'number') ? opts.volume : 1);
    var c = ctx;
    if (c && c.state === 'running' && buffers[name]) {
      try {
        var src = c.createBufferSource(), g = c.createGain();
        src.buffer = buffers[name]; g.gain.value = Math.min(1, vol);
        src.connect(g); g.connect(c.destination); src.start(0);
        return;
      } catch (e) { /* fall through */ }
    }
    htmlAudio(name, vol);
    load(name);
  }

  // looping call tones (incoming: ringtone + vibration, outgoing: soft "calling" tone)
  function ring(kind) {
    stopRing();
    if (!enabled() && kind !== 'in') return true;                  // sounds are off: stay silent (calls still ring)
    try {
      var name = kind === 'in' ? 'ringtone' : 'ringback';
      ringEl = new Audio(BASE + FILES[name]);
      ringEl.loop = true; ringEl.volume = VOLUME[name];
      var p = ringEl.play(); if (p && p.catch) p.catch(function () { /* blocked */ });
      if (kind === 'in' && navigator.vibrate) {
        var buzz = function () { try { navigator.vibrate([600, 300, 600]); } catch (e) { /* ignore */ } };
        buzz(); ringVibe = setInterval(buzz, 3200);
      }
      return true;
    } catch (e) { ringEl = null; return false; }
  }
  function stopRing() {
    if (ringVibe) { clearInterval(ringVibe); ringVibe = null; try { navigator.vibrate && navigator.vibrate(0); } catch (e) { /* ignore */ } }
    if (ringEl) { try { ringEl.pause(); ringEl.src = ''; } catch (e) { /* ignore */ } ringEl = null; }
  }

  window.VeloSound = { play: play, ring: ring, stopRing: stopRing, enabled: enabled, unlock: unlock };
})();
