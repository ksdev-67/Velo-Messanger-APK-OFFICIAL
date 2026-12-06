#!/usr/bin/env node
/* =============================================================================
   prepare-web.mjs  —  turns an app's website folder (<app>/web) into the folder the
   Android app loads (<app>/www).

   Usage (from the repo root or from inside an app folder):
       node shared/prepare-web.mjs --app velo-msg
       node ../shared/prepare-web.mjs --app velo-msg

   What it does
     1. copies <app>/web  ->  <app>/www         (your website files stay untouched)
     2. copies shared/native-bridge.js and shared/velo-native.css into www
     3. index.html : adds the native bridge, removes the OneSignal *web* SDK
                     (the Android app uses the native OneSignal plugin instead),
                     drops viewport-fit=cover so the status bar never covers the header
     4. app.js     : swaps Google's pop-up sign-in for the native Google account pop-up
                     (Google blocks OAuth pop-ups inside a WebView), and points the
                     link-preview call at the API server.  Everything else is unchanged.

   Every patch is checked: if you edit app.js so much that a patch no longer
   matches, the build STOPS with a clear message instead of making a broken app.
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const appName = arg('app');
let appDir;
if (appName) appDir = path.resolve(repoRoot, appName);
else if (fs.existsSync(path.join(process.cwd(), 'capacitor.config.json'))) appDir = process.cwd();
else { console.error('Usage: node shared/prepare-web.mjs --app <velo-msg|velo-bs>'); process.exit(2); }

const webDir = path.join(appDir, 'web');
const wwwDir = path.join(appDir, 'www');
const bridgeSrc = path.join(here, 'native-bridge.js');

for (const p of [webDir, bridgeSrc]) {
  if (!fs.existsSync(p)) { console.error('Missing: ' + p); process.exit(2); }
}

const problems = [];
const done = [];
const fail = (msg) => problems.push(msg);

// ---------------------------------------------------------------- copy files
fs.rmSync(wwwDir, { recursive: true, force: true });
fs.mkdirSync(wwwDir, { recursive: true });
const SKIP = new Set(['api', 'node_modules', '.git', '.DS_Store', 'README.txt', 'README.md']);
function copyDir(from, to) {
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(ent.name) || ent.name.endsWith('.map')) continue;
    const a = path.join(from, ent.name), b = path.join(to, ent.name);
    if (ent.isDirectory()) { fs.mkdirSync(b, { recursive: true }); copyDir(a, b); }
    else fs.copyFileSync(a, b);
  }
}
copyDir(webDir, wwwDir);
fs.copyFileSync(bridgeSrc, path.join(wwwDir, 'native-bridge.js'));

// ---------------------------------------------------------------- helpers
function must(text, re, label) {
  if (!re.test(text)) { fail(label + ' — pattern not found: ' + re); return false; }
  return true;
}
function replaceAllChecked(text, re, to, label, { min = 1, max = Infinity } = {}) {
  const found = text.match(re);
  const n = found ? found.length : 0;
  if (n < min || n > max) { fail(`${label} — expected ${min}${max === Infinity ? '+' : '..' + max} match(es), found ${n}`); return text; }
  done.push(`${label} (${n})`);
  return text.replace(re, to);
}

function replaceLiteral(text, from, to, label) {
  const n = text.split(from).length - 1;
  if (n !== 1) { fail(`${label} — expected exactly 1 match, found ${n}`); return text; }
  done.push(`${label} (1)`);
  return text.replace(from, () => to);
}

const nativeCssSrc = path.join(here, 'velo-native.css');
if (!fs.existsSync(nativeCssSrc)) { console.error('Missing: ' + nativeCssSrc); process.exit(2); }
fs.copyFileSync(nativeCssSrc, path.join(wwwDir, 'velo-native.css'));
for (const f of ['velo-sounds.js', 'velo-call-ui.css', 'velo-appicon.js']) {
  const src = path.join(here, f);
  if (!fs.existsSync(src)) { console.error('Missing: ' + src); process.exit(2); }
  fs.copyFileSync(src, path.join(wwwDir, f));
}
const soundsSrc = path.join(here, 'sounds');
const soundsDst = path.join(wwwDir, 'sounds');
fs.mkdirSync(soundsDst, { recursive: true });
for (const f of fs.readdirSync(soundsSrc)) if (f.endsWith('.wav')) fs.copyFileSync(path.join(soundsSrc, f), path.join(soundsDst, f));

// ---------------------------------------------------------------- index.html
const indexPath = path.join(wwwDir, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');

if (!html.includes('native-bridge.js')) {
  html = replaceAllChecked(html, /<head>/i, '<head>\n<script src="native-bridge.js"></script>\n<script src="velo-sounds.js"></script>\n<script src="velo-appicon.js" defer></script>', 'index.html: add native-bridge.js', { min: 1, max: 1 });
}
// the OneSignal WEB sdk cannot run in a WebView; the native plugin takes over (see native-bridge.js)
html = replaceAllChecked(html, /<script[^>]*OneSignalSDK\.page\.js[^>]*><\/script>[ \t]*\r?\n?/gi, '', 'index.html: remove OneSignal web SDK', { min: 0, max: 2 });
// phone-only layout: fill the WebView, no desktop frame, no --vh measuring (see velo-native.css above)
html = replaceAllChecked(html, /(<link[^>]*href="style\.css"[^>]*>)/gi, '$1\n<link rel="stylesheet" href="velo-native.css">\n<link rel="stylesheet" href="velo-call-ui.css">', 'index.html: add velo-native.css', { min: 1, max: 1 });
// with viewport-fit=cover the page would draw under the status bar; Capacitor then pads it correctly without it
html = replaceAllChecked(html, /,\s*viewport-fit=cover/gi, '', 'index.html: drop viewport-fit=cover', { min: 0, max: 2 });
// ---- v2.0: version label, call screen labels, "Sounds" switch
html = replaceLiteral(html, '<div class="about-ver">Version 1.0</div>', '<div class="about-ver">Version 2.0</div>', 'index.html: About shows Version 2.0');
html = replaceLiteral(html, '<div class="pulse-ring"></div><div class="pulse-ring d2"></div>', '<div class="pulse-ring"></div><div class="pulse-ring d2"></div><div class="pulse-ring d3"></div>', 'index.html: third call ripple');
html = replaceLiteral(html, 'id="callMuteBtn" aria-label="Mute"', 'id="callMuteBtn" aria-label="Mute" data-label="Mute"', 'index.html: call button label (mute)');
html = replaceLiteral(html, 'id="callCamBtn" aria-label="Camera"', 'id="callCamBtn" aria-label="Camera" data-label="Camera"', 'index.html: call button label (camera)');
html = replaceLiteral(html, 'id="callEndBtn" aria-label="End call"', 'id="callEndBtn" aria-label="End call" data-label="End"', 'index.html: call button label (end)');
html = replaceLiteral(html, 'id="callAcceptBtn" aria-label="Accept call"', 'id="callAcceptBtn" aria-label="Accept call" data-label="Accept"', 'index.html: call button label (accept)');
const SOUNDS_ROW = '<label class="toggle-row">\n' +
  '          <span class="ic"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg></span>\n' +
  '          <span class="tx">Message &amp; Call Sounds</span>\n' +
  '          <span class="switch"><input type="checkbox" id="toggleSounds" checked><span class="track"></span><span class="knob"></span></span>\n' +
  '        </label>\n' +
  '        <div class="toggle-row" id="soundRowMsg" role="button" tabindex="0" style="display:none; cursor:pointer;">\n' +
  '          <span class="ic"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg></span>\n' +
  '          <span class="tx">Notification sound</span>\n' +
  '          <span class="muted" id="soundValMsg" style="font-size:12px; max-width:46%; text-align:right; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"></span>\n' +
  '        </div>\n' +
  '        <div class="toggle-row" id="soundRowCall" role="button" tabindex="0" style="display:none; cursor:pointer;">\n' +
  '          <span class="ic"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z"/></svg></span>\n' +
  '          <span class="tx">Call ringtone</span>\n' +
  '          <span class="muted" id="soundValCall" style="font-size:12px; max-width:46%; text-align:right; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"></span>\n' +
  '        </div>\n' +
  '        <div class="toggle-row" id="batteryRow" role="button" tabindex="0" style="display:none; cursor:pointer;">\n' +
  '          <span class="ic"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z"/></svg></span>\n' +
  '          <span class="tx">Instant delivery (battery)</span>\n' +
  '          <span class="muted" id="batteryVal" style="font-size:12px; max-width:46%; text-align:right; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"></span>\n' +
  '        </div>\n' +
  '        <div class="toggle-row" id="notifyRow" role="button" tabindex="0" style="display:none; cursor:pointer;">\n' +
  '          <span class="ic"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.1V12a10 10 0 1 1-5.9-9.1"/><path d="m22 4-10 10-3-3"/></svg></span>\n' +
  '          <span class="tx">Notification check</span>\n' +
  '          <span class="muted" id="notifyVal" style="font-size:12px; max-width:46%; text-align:right; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"></span>\n' +
  '        </div>\n' +
  '        ';
html = replaceAllChecked(html, /<label class="toggle-row">(?:(?!<\/label>)[\s\S])*?id="toggleMuteCalls"/, (m) => SOUNDS_ROW + m, 'index.html: sounds switch in Notifications', { min: 1, max: 1 });
// ---- v2.0.6: Settings > App Icon (the same picker opens when the Velo logo / name is held; see velo-appicon.js)
const APP_ICON_ROW = '<button class="action-row" id="openAppIconRow" type="button">\n' +
  '        <span class="ic"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/></svg></span>\n' +
  '        <div class="tx"><div class="t1">App Icon</div><div class="t2">Change the Velo icon on your phone and in the app</div></div>\n' +
  '        <span class="chev"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg></span>\n' +
  '      </button>\n      ';
html = replaceLiteral(html, '<button class="action-row" id="logoutBtn" style="margin-top:6px;">', APP_ICON_ROW + '<button class="action-row" id="logoutBtn" style="margin-top:6px;">', 'index.html: Settings > App Icon row');
must(html, /<script[^>]*type="module"[^>]*src="app\.js/i, 'index.html: app.js module script');
fs.writeFileSync(indexPath, html);

// ---------------------------------------------------------------- app.js
const appPath = path.join(wwwDir, 'app.js');
let js = fs.readFileSync(appPath, 'utf8');

const HELPER = `
/* ===================== VELO ANDROID APP — added by shared/prepare-web.mjs =====================
   Google blocks its sign-in pop-up inside an Android WebView. Inside the app, window.VeloNative
   (native-bridge.js) shows the NATIVE Google account pop-up instead, and the result is handed to
   Firebase as a credential. On the website window.VeloNative does not exist, so nothing changes. */
const veloIsNative = () => !!(window.VeloNative && window.VeloNative.googleSignIn);
const veloApiUrl = (p) => (veloIsNative() ? API_BASE + p : p);
async function veloNativeCredential(provider, loginHint) {
  const scopes = (provider && typeof provider.getScopes === 'function') ? provider.getScopes() : [];
  const r = await window.VeloNative.googleSignIn({ scopes, loginHint });
  return { cred: GoogleAuthProvider.credential(r.idToken, r.accessToken || undefined), accessToken: r.accessToken || null };
}
async function veloSignIn(authInst, provider) {
  if (!veloIsNative()) return signInWithPopup(authInst, provider);
  const n = await veloNativeCredential(provider);
  const result = await signInWithCredential(authInst, n.cred);
  try { result.__veloAccessToken = n.accessToken; } catch (e) { /* ignore */ }
  return result;
}
async function veloReauth(user, provider) {
  if (!veloIsNative()) return reauthenticateWithPopup(user, provider);
  const n = await veloNativeCredential(provider, user && user.email);
  const result = await reauthenticateWithCredential(user, n.cred);
  try { result.__veloAccessToken = n.accessToken; } catch (e) { /* ignore */ }
  return result;
}
const veloCredFromResult = (result) => (result && result.__veloAccessToken) ? { accessToken: result.__veloAccessToken } : GoogleAuthProvider.credentialFromResult(result);
/* ===================== end of Android additions ===================== */
`;

if (!js.includes('veloNativeCredential')) {
  // 1) call sites first (so the import line and helper below keep the original names)
  js = replaceAllChecked(js, /\bsignInWithPopup\(auth,/g, 'veloSignIn(auth,', 'app.js: signInWithPopup -> native', { min: 1, max: 3 });
  js = replaceAllChecked(js, /\breauthenticateWithPopup\(auth\.currentUser,/g, 'veloReauth(auth.currentUser,', 'app.js: reauthenticateWithPopup -> native', { min: 1, max: 4 });
  js = replaceAllChecked(js, /\bGoogleAuthProvider\.credentialFromResult\(/g, 'veloCredFromResult(', 'app.js: credentialFromResult', { min: 1, max: 4 });
  js = replaceAllChecked(js, /fetch\('\/api\/link-preview'/g, "fetch(veloApiUrl('/api/link-preview')", 'app.js: link-preview URL', { min: 0, max: 2 });

  // 2) the firebase-auth import needs the two credential functions
  if (must(js, /import\s*\{[^}]*\breauthenticateWithPopup\b[^}]*\}\s*from\s*"https:\/\/www\.gstatic\.com\/firebasejs\/[^"]+\/firebase-auth\.js"/, 'app.js: firebase-auth import')) {
    js = js.replace(/(import\s*\{[^}]*?)(\breauthenticateWithPopup\b)([^}]*\}\s*from\s*"https:\/\/www\.gstatic\.com\/firebasejs\/[^"]+\/firebase-auth\.js")/,
      '$1$2, signInWithCredential, reauthenticateWithCredential$3');
    done.push('app.js: import signInWithCredential + reauthenticateWithCredential');
  }
  // 3) the helper block goes right after `const auth = getAuth(...)`
  if (must(js, /const auth = getAuth\([A-Za-z0-9_]+\);/, 'app.js: const auth = getAuth(...)')) {
    js = js.replace(/(const auth = getAuth\([A-Za-z0-9_]+\);)/, '$1\n' + HELPER);
    done.push('app.js: native Google sign-in helper block');
  }
  // API_BASE must exist for the link-preview call
  must(js, /const API_BASE\s*=\s*'https?:\/\/[^']+'/, 'app.js: const API_BASE = \'https://…\'');
}
// the Google profile picture in the "Continuing As" card: never show a broken-image icon
js = replaceAllChecked(js, /av\.src = g\.photoURL;/g,
  "av.referrerPolicy = 'no-referrer'; av.onerror = () => { av.style.display = 'none'; }; av.src = g.photoURL;",
  'app.js: Google avatar falls back quietly', { min: 0, max: 2 });

// ---- WhatsApp-style start: chats come from the phone's own copy, so they show instantly (even offline) ----
js = replaceLiteral(js, 'getFirestore, doc, setDoc,',
  'getFirestore, initializeFirestore, persistentLocalCache, persistentSingleTabManager, getDocFromCache, doc, setDoc,',
  'app.js: import Firestore local-cache helpers');
js = replaceLiteral(js, 'const db = getFirestore(fbApp);',
  "const db = (() => { try { return initializeFirestore(fbApp, { localCache: persistentLocalCache({ tabManager: persistentSingleTabManager() }) }); } catch (e) { console.warn('Firestore local cache unavailable', e); return getFirestore(fbApp); } })();",
  'app.js: Firestore keeps a local copy of your data');
js = replaceLiteral(js,
  "try { snap = await getDoc(doc(db, 'veloUsers', user.uid)); } catch (e) { console.error(e); failed = true; }",
  "try {\n" +
  "    try { snap = await getDocFromCache(doc(db, 'veloUsers', user.uid)); } catch (e) { snap = null; }\n" +
  "    if (snap && snap.exists()) {\n" +
  "      getDoc(doc(db, 'veloUsers', user.uid)).then((s) => { if (s && s.exists() && state.me && state.me.uid === user.uid) Object.assign(state.me, s.data()); }).catch(() => {});\n" +
  "    } else { snap = await getDoc(doc(db, 'veloUsers', user.uid)); }\n" +
  "  } catch (e) { console.error(e); failed = true; }",
  'app.js: open the saved profile instantly (works offline)');
js = replaceLiteral(js, 'const splashGuard = setTimeout(() => hideSplash(), 14000);',
  'const splashGuard = setTimeout(() => hideSplash(), window.VELO_WARM ? 2500 : 14000);',
  'app.js: splash guard (warm start)');
js = replaceLiteral(js, 'const wait = Math.max(0, 1200 - (Date.now() - splashStartedAt));',
  'const wait = window.VELO_WARM ? 0 : Math.max(0, 1200 - (Date.now() - splashStartedAt));',
  'app.js: no minimum splash time (warm start)');
js = replaceLiteral(js, 'enterApp({ onFirstLoad: hideSplash });',
  "enterApp({ onFirstLoad: () => { try { localStorage.setItem('velo:warm', '1'); } catch (e) {} hideSplash(); } });",
  'app.js: remember that this phone is signed in');
js = replaceLiteral(js, 'function pushLogout() {',
  "function pushLogout() {\n  try { localStorage.removeItem('velo:warm'); } catch (e) { /* ignore */ }",
  'app.js: forget it on log-out');

// ---- calls: ring the other person with a push notification (needs api/call-notify.js on the Velo server) ----
// the call push starts at the same moment as the call document is written (the server waits for the document to land)
js = replaceLiteral(js, "try { ref = await addDoc(collection(db, 'calls'), { from: state.me.uid,",
  "try { ref = doc(collection(db, 'calls')); apiCall('/api/call-notify', { callId: ref.id }).catch(() => {}); await setDoc(ref, { from: state.me.uid,",
  'app.js: push notification for an outgoing call (sent while the call is being saved)');

// ---- calls: a call opened from a notification (tap / Answer / Decline) or from a call push ----
js = replaceLiteral(js, "if (d.chatId) { pendingOpenChat = d.chatId; pendingOpenAt = Date.now(); tryOpenPending(); }",
  "if (d.chatId) { pendingOpenChat = d.chatId; pendingOpenAt = Date.now(); tryOpenPending(); }\n    if (d.type === 'call' && d.callId) openCallFromPush(String(d.callId), 0);",
  'app.js: tapping a call notification opens the call');
const CALL_HELPERS = String.raw`// A call push was tapped / answered from a notification: show the ringing screen (and answer it if asked).
async function openCallFromPush(callId, tries, autoAnswer, quiet) {
  try {
    if (!state.me) { if (tries < 60) setTimeout(() => openCallFromPush(callId, tries + 1, autoAnswer, quiet), 500); return; }
    if (callSt.id === callId && callSt.role) { if (autoAnswer && callSt.role === 'callee' && !callSt.accepted) byId('callAcceptBtn').click(); return; }
    if (callSt.id || callSt.role) return;                                    // another call screen is already up
    const s = await getDoc(doc(db, 'calls', callId));
    const d = s.exists() ? s.data() : null;
    if (d && d.to !== state.me.uid) return;
    if (d && d.status === 'ringing' && Date.now() - tsMillis(d.createdAt) < 90000) {
      incomingCall(callId, d);
      if (autoAnswer) {
        let n = 0;
        const iv = setInterval(() => {
          n++;
          if (callSt.id === callId && callSt.role === 'callee' && !callSt.accepted && !byId('callScreen').classList.contains('hidden')) { clearInterval(iv); byId('callAcceptBtn').click(); }
          else if (n > 80) clearInterval(iv);
        }, 100);
      }
    } else if (!quiet) toast('That call has already ended');
  } catch (e) { /* ignore */ }
}
// Decline pressed on the call notification: tell the caller, then go back to what the person was doing.
async function veloDeclineCall(callId, tries) {
  try {
    if (!state.me) { if (tries < 60) setTimeout(() => veloDeclineCall(callId, tries + 1), 500); return; }
    if (callSt.id === callId && callSt.role) endCall('user');
    else await updateDoc(doc(db, 'calls', callId), { status: 'declined' });
  } catch (e) { /* ignore */ }
  try { if (window.VeloAndroid && (!callSt.id || callSt.id === callId)) window.VeloAndroid.minimize(); } catch (e) { /* ignore */ }
}
window.veloHandleNativeCall = function (c) {
  try {
    if (!c || !c.id) return;
    const id = String(c.id);
    if (c.action === 'decline') veloDeclineCall(id, 0);
    else openCallFromPush(id, 0, c.action === 'answer', c.action === 'ring');
  } catch (e) { /* ignore */ }
};
if (window.__veloPendingCall) { const pc = window.__veloPendingCall; window.__veloPendingCall = null; window.veloHandleNativeCall(pc); }
// Keep the Velo server (and the phone's connection to it) awake while the app is open, so messages and calls are pushed with no cold-start or connection delay.
(function veloWarmServer() {
  let last = 0;
  const ping = () => {
    const now = Date.now(); if (now - last < 20000) return; last = now;
    // The same kind of request the real push makes (same headers) → also opens the connection and fills the browser's CORS pre-check cache.
    const w = (path) => { try { fetch(API_BASE + path, { method: 'POST', mode: 'cors', cache: 'no-store', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer warm' }, body: '{"warm":true}' }).catch(() => {}); } catch (e) { /* ignore */ } };
    w('/api/notify'); w('/api/call-notify');
  };
  window.veloWarm = ping;
  setTimeout(ping, 2500);
  setInterval(() => { if (!document.hidden) ping(); }, 170000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ping(); });
  document.addEventListener('input', (e) => { if (e.target && e.target.id === 'msgInput') ping(); }, true);
})();
function tryOpenPending() {`;
js = replaceLiteral(js, 'function tryOpenPending() {', CALL_HELPERS, 'app.js: open / answer / decline a call from a notification + keep the server warm');
js = replaceLiteral(js, "if (callSt.id || callSt.role) { updateDoc(doc(db, 'calls', id), { status: 'busy' }).catch(() => {}); return; }",
  "if (callSt.id === id) return;                                                // same call already showing (push tap + live listener)\n  if (callSt.id || callSt.role) { updateDoc(doc(db, 'calls', id), { status: 'busy' }).catch(() => {}); return; }",
  'app.js: never mark the call you are looking at as busy');

// ---- v2.0 sounds: message sent / received, call tones ----
js = replaceLiteral(js, 'const res = await _addDoc(ref, data);',
  "try { if (window.VeloSound && data && data.from && !data.system && !data.imported && auth.currentUser && data.from === auth.currentUser.uid && /\\/messages$/.test((ref && ref.path) || '')) VeloSound.play('send'); } catch (e) { /* sound never blocks sending */ }   // plays at once, online or offline\n" +
  "  let res;\n" +
  "  if (data && !data.system && !data.imported && /^chats\\/[^/]+\\/messages$/.test((ref && ref.path) || '')) {\n" +
  "    res = doc(ref);                                                  // the message id is made first, so the push can leave at the same moment the message is saved\n" +
  "    try { pushAfterAdd(ref, res, data); } catch (e) { /* never block sending */ }\n" +
  "    await setDoc(res, data);\n" +
  "  } else res = await _addDoc(ref, data);",
  'app.js: sound when a message is sent + push while it is being saved');
js = replaceLiteral(js, 'function pushAfterAdd(ref, res, data) {',
  "function pushAfterAdd(ref, res, data) {\n  try { const seen = (window.__veloPushed = window.__veloPushed || new Set()); if (res && res.id) { if (seen.has(res.id)) return; seen.add(res.id); if (seen.size > 200) seen.delete(seen.values().next().value); } } catch (e) { /* ignore */ }",
  'app.js: never push the same message twice');
js = replaceLiteral(js, "apiCall('/api/notify', { chatId: m[1], messageId: res.id, appUrl: new URL('.', document.baseURI).href }).catch(() => {});",
  "apiCall('/api/notify', { chatId: m[1], messageId: res.id, to: chat ? (chat.participants || []).filter(p => p !== state.me.uid) : undefined, appUrl: new URL('.', document.baseURI).href }).catch(() => { try { window.__veloPushed.delete(res.id); } catch (e) { /* ignore */ } });   // if it failed (offline), the call after the message is saved tries again",
  'app.js: tell the server who is in the chat (saves one round trip)');
js = replaceLiteral(js, '  if (viewing) return;\n',
  "  try { window.VeloSound && VeloSound.play('receive', { volume: viewing ? 0.55 : 1 }); } catch (e) { /* ignore */ }\n  if (viewing) return;\n",
  'app.js: sound when a message arrives');
js = replaceLiteral(js, "['toggleLastSeen', 'toggleProfileDetails', 'toggleMuteCalls', 'toggleMuteMessages'].forEach(",
  "['toggleLastSeen', 'toggleProfileDetails', 'toggleMuteCalls', 'toggleMuteMessages', 'toggleSounds'].forEach(",
  'app.js: remember the Sounds switch');

// ---- v2.0 call screen: state attributes for the new look, tones, native ring hand-over ----
js = replaceLiteral(js, "function setCallUI(mode) {\n  byId('callScreen').classList.remove('hidden');",
  "function setCallUI(mode) {\n  byId('callScreen').classList.remove('hidden');\n  byId('callScreen').dataset.mode = mode; byId('callScreen').dataset.kind = callSt.kind;\n  byId('callEndBtn').setAttribute('data-label', mode === 'incoming' ? 'Decline' : 'End');",
  'app.js: call screen state attributes');
js = replaceLiteral(js, "{ outgoing: 'Calling…', incoming: 'Incoming ' + callSt.kind + ' call', connecting: 'Connecting…', live:",
  "{ outgoing: 'Calling', incoming: 'Incoming ' + callSt.kind + ' call', connecting: 'Connecting', live:",
  'app.js: call status wording');
js = replaceLiteral(js, 'function ringStart(kind) {\n  ringStop();',
  "function ringStart(kind) {\n  ringStop();\n  try { if (kind === 'in' && window.VeloAndroid && callSt.id && window.VeloAndroid.isCallRinging(String(callSt.id))) return; } catch (e) { /* ignore */ }   // the notification is already ringing\n  try { if (window.VeloSound && VeloSound.ring(kind)) return; } catch (e) { /* ignore */ }",
  'app.js: professional ringtone / calling tone');
js = replaceLiteral(js, 'function ringStop() { if (callSt.ring) {',
  'function ringStop() { try { window.VeloSound && VeloSound.stopRing(); } catch (e) { /* ignore */ } if (callSt.ring) {',
  'app.js: stop the call tone');
js = replaceLiteral(js, 'callSt.connected = true;\n  ringStop(); clearTimeout(callSt.ringTimeout);',
  "callSt.connected = true;\n  ringStop(); clearTimeout(callSt.ringTimeout);\n  try { window.VeloSound && VeloSound.play('call_connect'); } catch (e) { /* ignore */ }",
  'app.js: call connected tone');
js = replaceLiteral(js, 'callSt.ended = true;\n  const { id, role, peerId, kind, connected, accepted, chatId } = callSt;',
  "callSt.ended = true;\n  try { window.VeloSound && VeloSound.play('call_end'); } catch (e) { /* ignore */ }\n  const { id, role, peerId, kind, connected, accepted, chatId } = callSt;",
  'app.js: call ended tone');
js = replaceLiteral(js, '  callSt.accepted = true;\n  ringStop();',
  "  callSt.accepted = true;\n  try { window.VeloAndroid && window.VeloAndroid.cancelCall(String(callSt.id || '')); } catch (e) { /* ignore */ }   // stop the notification ringing\n  ringStop();",
  'app.js: answering stops the notification ring');
js = replaceLiteral(js, 'function finishCall() {\n  clearInterval(callSt.timer);',
  "function finishCall() {\n  callSt.remoteVideoTrack = null;\n  try { if (window.VeloAndroid) { window.VeloAndroid.cancelCall(String(callSt.id || '')); window.VeloAndroid.callEnded(); } } catch (e) { /* ignore */ }\n  clearInterval(callSt.timer);",
  'app.js: call finished -> stop notification, leave the lock screen');

// ---- friend's camera off: avatar + name + "Camera off" icon instead of the WebView's grey "play" circle ----
const CALL_CAM_FIX = `const VELO_NO_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
function veloQuietVideo(v) {
  // the phone's WebView draws a big grey "play" circle on a video that has no picture yet: give it an empty poster and no controls
  try { v.setAttribute('poster', VELO_NO_POSTER); v.controls = false; v.removeAttribute('controls'); v.disablePictureInPicture = true; v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', ''); v.style.background = 'transparent'; } catch (e) { /* ignore */ }
}
function veloRemoteCamMuted() {
  try {
    const vt = callSt.remoteVideoTrack; if (vt && vt.isMuted) return true;
    const room = callSt.room;
    if (room && room.remoteParticipants) {
      for (const p of room.remoteParticipants.values()) {
        const pubs = p.trackPublications || p.tracks; if (!pubs) continue;
        for (const pub of pubs.values()) { if (pub.kind === 'video' && pub.isMuted) return true; }
      }
    }
  } catch (e) { /* ignore */ }
  return false;
}
function veloCamOffBadge() {
  if (document.getElementById('callCamOff')) return;
  const c = document.getElementById('callCenter'); if (!c) return;
  const b = document.createElement('div'); b.id = 'callCamOff'; b.className = 'call-camoff';
  b.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.66 6H14a2 2 0 0 1 2 2v2.5l5.25-3.06A.5.5 0 0 1 22 7.87v8.2"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/><path d="m2 2 20 20"/></svg><span>Camera off</span>';
  c.appendChild(b);
}
function updateCallLayout() {
  const rem = byId('callRemote');
  const haveVideo = !!rem.querySelector('video');
  const camOff = haveVideo && veloRemoteCamMuted();       // the friend turned the camera off
  const hasRemote = haveVideo && !camOff;                 // pictures are really coming in
  veloCamOffBadge();
  rem.querySelectorAll('video').forEach(veloQuietVideo);
  rem.classList.toggle('hidden', !haveVideo);             // only covered (not hidden) while the camera is off, so the video resumes by itself
  byId('callScreen').classList.toggle('has-video', hasRemote);
  byId('callScreen').classList.toggle('peer-cam-off', camOff);
  byId('callNameLine').classList.toggle('hidden', !(hasRemote && callSt.connected));
  byId('callLocal').classList.toggle('hidden', !callSt.camOn);
  veloQuietVideo(byId('callLocal'));
}`;
js = replaceLiteral(js, `function updateCallLayout() {
  const rem = byId('callRemote');
  const hasRemote = !!rem.querySelector('video');
  rem.classList.toggle('hidden', !hasRemote);
  byId('callScreen').classList.toggle('has-video', hasRemote);
  byId('callNameLine').classList.toggle('hidden', !(hasRemote && callSt.connected));
  byId('callLocal').classList.toggle('hidden', !callSt.camOn);
}`, CALL_CAM_FIX, 'app.js: friend camera off -> avatar, name and camera-off icon');
js = replaceLiteral(js, "const el = track.attach(); el.playsInline = true;\n    byId('callRemote').innerHTML = ''; byId('callRemote').appendChild(el);",
  "const el = track.attach(); el.playsInline = true; veloQuietVideo(el);\n    callSt.remoteVideoTrack = track;\n    try { if (!track.__veloMuteWatch) { track.__veloMuteWatch = true; track.on('muted', () => updateCallLayout()); track.on('unmuted', () => updateCallLayout()); } } catch (e) { /* ignore */ }\n    byId('callRemote').innerHTML = ''; byId('callRemote').appendChild(el);",
  'app.js: watch the friend camera on / off');
js = replaceLiteral(js, "room.on(lk.RoomEvent.TrackUnsubscribed, (track) => { track.detach().forEach(el => el.remove()); updateCallLayout(); });",
  "room.on(lk.RoomEvent.TrackUnsubscribed, (track) => { track.detach().forEach(el => el.remove()); if (callSt.remoteVideoTrack === track) callSt.remoteVideoTrack = null; updateCallLayout(); });\n  room.on(lk.RoomEvent.TrackMuted, () => updateCallLayout()); room.on(lk.RoomEvent.TrackUnmuted, () => updateCallLayout());",
  'app.js: room mute / unmute events');

fs.writeFileSync(appPath, js);

// ---------------------------------------------------------------- report
const rel = (p) => path.relative(repoRoot, p);
if (problems.length) {
  console.error('\n✖ prepare-web FAILED for ' + rel(appDir));
  problems.forEach((p) => console.error('  - ' + p));
  console.error('\nThe website files in ' + rel(webDir) + ' changed more than shared/prepare-web.mjs expects.');
  console.error('Fix the patterns at the top of that script (or restore the original lines) and run again.');
  process.exit(1);
}
console.log('✔ prepared ' + rel(wwwDir) + '  (from ' + rel(webDir) + ')');
done.forEach((d) => console.log('   · ' + d));
