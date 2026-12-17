/* velo-gate.js (4.1.0) — pasted INLINE into the <head> of index.html by prepare-web.mjs, so it also works in file updates.
   1) A phone that is signed in gets class "velo-in" on <html> from the very first paint; velo-native.css then hides the
      Welcome / Login / Register screens, so they can never flash up after a crash, a slow start or a lost connection.
      (app.js sets / clears the same marker: "velo:session" — it is removed only by Log out / Delete account.)
   2) Safety net: if such a phone has not reached any real screen after 9 seconds, a small "Try again / Log out" page is shown
      instead of an empty window. It goes away by itself as soon as the app is up. */
(function () {
  try {
    var root = document.documentElement;
    if (!(localStorage.getItem('velo:session') || localStorage.getItem('velo:warm') === '1')) return;
    root.classList.add('velo-in');
    var up = function () { return !!document.querySelector('.screen.active:not(.auth-screen)'); };
    var box = null, t0 = Date.now();
    var show = function () {
      if (box || up() || !root.classList.contains('velo-in')) return;
      box = document.createElement('div'); box.id = 'veloRescue';
      box.innerHTML = '<b>Velo is taking longer than usual</b><span>Your chats are safe. Try again, or log out to sign in fresh.</span><button type="button" id="vrTry">Try again</button><button type="button" class="alt" id="vrOut">Log out</button>';
      root.appendChild(box);
      box.querySelector('#vrTry').onclick = function () { location.reload(); };
      box.querySelector('#vrOut').onclick = function () {
        try {
          var del = [];
          for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && (k.indexOf('velo:verified:') === 0 || k.indexOf('velo:me:') === 0 || k === 'velo:session' || k === 'velo:warm')) del.push(k); }
          del.forEach(function (k) { localStorage.removeItem(k); });
        } catch (e) { /* ignore */ }
        location.reload();
      };
    };
    setTimeout(show, 9000);
    var t = setInterval(function () {
      if (box && up()) { box.remove(); box = null; }
      if (!box && up() && Date.now() - t0 > 12000) clearInterval(t);
    }, 1000);
  } catch (e) { /* ignore */ }
})();
