#!/usr/bin/env node
/* ======================================================================   prepare-web.mjs  —  turns an app's website folder (<app>/web) into the folder the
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
for (const f of ['velo-sounds.js', 'velo-call-ui.css', 'velo-appicon.js', 'velo-ui4.css', 'velo-glass.css', 'velo-glass.js', 'velo-popups.js', 'velo-updater.js', 'velo-morph.js']) {
  const src = path.join(here, f);
  if (!fs.existsSync(src)) { console.error('Missing: ' + src); process.exit(2); }
  fs.copyFileSync(src, path.join(wwwDir, f));
}
// libraries that used to come from the internet at every start are shipped inside the app (instant, works offline)
const vendorDst = path.join(wwwDir, 'vendor');
fs.mkdirSync(vendorDst, { recursive: true });
for (const f of ['firebase-10.13.2.js', 'jszip-3.10.1.min.js']) {
  const src = path.join(here, 'vendor', f);
  if (!fs.existsSync(src)) { console.error('Missing: ' + src); process.exit(2); }
  fs.copyFileSync(src, path.join(vendorDst, f));
}
const soundsSrc = path.join(here, 'sounds');
const soundsDst = path.join(wwwDir, 'sounds');
fs.mkdirSync(soundsDst, { recursive: true });
for (const f of fs.readdirSync(soundsSrc)) if (f.endsWith('.wav')) fs.copyFileSync(path.join(soundsSrc, f), path.join(soundsDst, f));

// ---------------------------------------------------------------- index.html
const indexPath = path.join(wwwDir, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');

if (!html.includes('native-bridge.js')) {
  html = replaceAllChecked(html, /<head>/i, '<head>\n<script src="native-bridge.js"></script>\n<script src="velo-sounds.js"></script>\n<script src="velo-appicon.js" defer></script>\n<script src="velo-popups.js" defer></script>\n<script src="velo-glass.js" defer></script>\n<script src="velo-updater.js" defer></script>\n<script src="velo-morph.js"></script>', 'index.html: add native-bridge.js', { min: 1, max: 1 });
}
// 4.1.0: the stay-signed-in gate is part of index.html itself (so file updates carry it too)
html = replaceLiteral(html, '<script src="native-bridge.js"></script>', '<script src="native-bridge.js"></script>\n<script>\n' + fs.readFileSync(path.join(here, 'velo-gate.js'), 'utf8') + '</script>', 'index.html: stay-signed-in gate (inline)');
// the OneSignal WEB sdk cannot run in a WebView; the native plugin takes over (see native-bridge.js)
html = replaceAllChecked(html, /<script[^>]*OneSignalSDK\.page\.js[^>]*><\/script>[ \t]*\r?\n?/gi, '', 'index.html: remove OneSignal web SDK', { min: 0, max: 2 });
// phone-only layout: fill the WebView, no desktop frame, no --vh measuring (see velo-native.css above)
html = replaceAllChecked(html, /(<link[^>]*href="style\.css"[^>]*>)/gi, '$1\n<link rel="stylesheet" href="velo-native.css">\n<link rel="stylesheet" href="velo-call-ui.css">\n<link rel="stylesheet" href="velo-ui4.css">\n<link rel="stylesheet" href="velo-glass.css">', 'index.html: add velo-native.css', { min: 1, max: 1 });
// with viewport-fit=cover the page would draw under the status bar; Capacitor then pads it correctly without it
html = replaceAllChecked(html, /,\s*viewport-fit=cover/gi, '', 'index.html: drop viewport-fit=cover', { min: 0, max: 2 });
// ---- v2.0: version label, call screen labels, "Sounds" switch
const APP_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(process.env.APP_VERSION || '') ? process.env.APP_VERSION : '4.1.0';   // the build workflow's version (versionName)
html = replaceLiteral(html, '<div class="about-ver">Version 1.0</div>', `<div class="about-ver">Version ${APP_VERSION}</div>`, 'index.html: About shows the app version');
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
// ---- v4.0: Settings > App Updates (the app updates itself from the GitHub releases of Velo-Updates: see velo-updater.js / VeloUpdater.java / VeloRelease.java)
const APP_UPDATES_ROW = '<button class="action-row" id="openUpdatesRow" type="button">\n' +
  '        <span class="ic"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/></svg></span>\n' +
  '        <div class="tx"><div class="t1">App Updates</div><div class="t2" id="vuRowSub">Updates arrive as small files, never as an APK</div></div>\n' +
  '        <span class="chev"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg></span>\n' +
  '      </button>\n      ';
const MY_LINK_ROW = '<button class="action-row" id="shareMyLinkRow" type="button">\n' +
  '        <span class="ic"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11.5 4.43"/><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07l1.33-1.33"/></svg></span>\n' +
  '        <div class="tx"><div class="t1">My Velo Link</div><div class="t2">Copy and share a link that opens a chat with you</div></div>\n' +
  '        <span class="chev"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg></span>\n' +
  '      </button>\n      ';
html = replaceLiteral(html, '<button class="action-row" id="logoutBtn" style="margin-top:6px;">', MY_LINK_ROW + APP_UPDATES_ROW + '<button class="action-row" id="logoutBtn" style="margin-top:6px;">', 'index.html: Settings > My Velo Link + App Updates rows');
// (the app icon picker has no Settings row: it is a hidden feature, opened by holding the Velo logo / name - see velo-appicon.js)
// ---- v4.0: "Back Up To" switches (phone / Google Drive), the old download row goes away
const VB_ROW = (id, title, sub, icon) => '<label class="toggle-row">\n' +
  '          <span class="ic">' + icon + '</span>\n' +
  '          <span class="tx">' + title + '<small>' + sub + '</small></span>\n' +
  '          <span class="switch"><input type="checkbox" id="' + id + '"><span class="track"></span><span class="knob"></span></span>\n' +
  '        </label>\n      ';
const VB_ICON_PHONE = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/></svg>';
const VB_ICON_CLOUD = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 7.97Z"/></svg>';
const VB_ICON_BOTH = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="9" height="15" rx="2.5"/><path d="M5.5 18h2"/><path d="M14 17.5a3.6 3.6 0 0 1-.4-7.2A5 5 0 0 1 23 11a3.3 3.3 0 0 1-.6 6.5Z"/></svg>';
html = replaceLiteral(html, '<div class="bk-note">',
  '<div class="section-label">Back Up To</div>\n      <div class="vb-dest" id="vbDest">\n      ' +
  VB_ROW('toggleDestBoth', 'Back Up To Device &amp; Google Drive', 'A copy on this phone and one in your Google Drive', VB_ICON_BOTH) +
  VB_ROW('toggleDestDrive', 'Back Up To Google Drive Only', 'Only in your own Google Drive', VB_ICON_CLOUD) +
  VB_ROW('toggleDestDevice', 'Back Up To Device Only', 'Only on this phone, in readable folders', VB_ICON_PHONE) +
  '</div>\n      <div class="bk-note" id="vbNote">', 'index.html: Back Up To switches');
html = replaceLiteral(html, '<button class="action-row" id="backupFileBtn" type="button">', '<button class="action-row hidden" id="backupFileBtn" type="button">', 'index.html: hide the download-a-copy row (the phone backup replaces it)');
must(html, /<script[^>]*type="module"[^>]*src="app\.js/i, 'index.html: app.js module script');
html = replaceLiteral(html, '<script src="https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"></script>', '<script src="vendor/jszip-3.10.1.min.js" defer></script>', 'index.html: JSZip from inside the app');
fs.writeFileSync(indexPath, html);

// ---------------------------------------------------------------- app.js
const appPath = path.join(wwwDir, 'app.js');
let js = fs.readFileSync(appPath, 'utf8');
// the page is up and the sign-in state is known (other scripts read the flag)
js = replaceLiteral(js, 'if (!authReady) { authReady = true; hideSplash(); }', 'if (!authReady) { authReady = true; window.__veloBooted = true; hideSplash(); }', 'app.js: boot flag for the self-update');

// ---- 4.0.0: messages never flash or "disappear then send": the open chat is updated in place, not redrawn
js = replaceLiteral(js, "  body.innerHTML = html;\n  if (forceScroll || wasNearBottom) body.scrollTop = body.scrollHeight;", "  if (window.veloMorph) window.veloMorph(body, html); else body.innerHTML = html;\n  if (forceScroll || wasNearBottom) body.scrollTop = body.scrollHeight;", 'app.js: update the thread in place');
js = replaceLiteral(js, "  $$('#threadBody .bubble-row[data-msg]').forEach(row => {\n    bindLongPress(", "  $$('#threadBody .bubble-row[data-msg]').filter(veloOnce('lp')).forEach(row => {\n    bindLongPress(", 'app.js: long-press binds once');
js = replaceLiteral(js, "  $$('#threadBody .rx').forEach(chip =>", "  $$('#threadBody .rx').filter(veloOnce('rx')).forEach(chip =>", 'app.js: reaction chips bind once');
js = replaceLiteral(js, "  $$('#threadBody .poll-opt').forEach(btn =>", "  $$('#threadBody .poll-opt').filter(veloOnce('po')).forEach(btn =>", 'app.js: poll options bind once');
js = replaceLiteral(js, "  if (lock) lock.addEventListener('click', () => toast('Velo uses end-to-end", "  if (lock && veloOnce('e2e')(lock)) lock.addEventListener('click', () => toast('Velo uses end-to-end", 'app.js: lock notice binds once');
js = replaceLiteral(js, "  $$('#threadBody .bubble-row[data-msg]').forEach(bindSwipeReply);", "  $$('#threadBody .bubble-row[data-msg]').filter(veloOnce('sw')).forEach(bindSwipeReply);", 'app.js: swipe-to-reply binds once');
js = replaceLiteral(js, "  $$('#threadBody .quote').forEach(q =>", "  $$('#threadBody .quote').filter(veloOnce('qt')).forEach(q =>", 'app.js: quotes bind once');
js = replaceLiteral(js, "  $$('#threadBody .img-bubble img').forEach(img =>", "  $$('#threadBody .img-bubble img').filter(veloOnce('im')).forEach(img =>", 'app.js: photos bind once');
js = replaceLiteral(js, "  $$('#threadBody .vmsg').forEach(el => {\n    el.querySelector('.vp')", "  $$('#threadBody .vmsg').filter(veloOnce('vm')).forEach(el => {\n    el.querySelector('.vp')", 'app.js: voice notes bind once');
// the time of a message you just sent is the phone's estimate until the server answers (no jumping when it does)
js = replaceLiteral(js, "let msgs = snap.docs.map(d => Object.assign({ id: d.id }, d.data(), { ts: tsMillis(d.data().ts) }));", "let msgs = snap.docs.map(d => { const x = d.data({ serverTimestamps: 'estimate' }); return Object.assign({ id: d.id }, x, { ts: tsMillis(x.ts) }); });", 'app.js: stable time for a message being sent');
js = replaceLiteral(js, "const mapMsgDoc = (d) => Object.assign({ id: d.id }, d.data(), { ts: tsMillis(d.data().ts) });", "const mapMsgDoc = (d) => { const x = d.data({ serverTimestamps: 'estimate' }); return Object.assign({ id: d.id }, x, { ts: tsMillis(x.ts) }); };", 'app.js: stable time (preload)');
// sending never waits for the server: the message is on screen at once, online or offline, and goes out when it can
js = replaceAllChecked(js, /    await updateDoc\(doc\(db, 'chats', chatId\), updates\);/g, "    updateDoc(doc(db, 'chats', chatId), updates).catch((err) => console.error(err));", 'app.js: chat preview update does not wait', { min: 3, max: 4 });


const HELPER = `
/* ===================== VELO ANDROID APP — added by shared/prepare-web.mjs ==============   Google blocks its sign-in pop-up inside an Android WebView. Inside the app, window.VeloNative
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
  "const db = (() => { try { return initializeFirestore(fbApp, { localCache: persistentLocalCache({ tabManager: persistentSingleTabManager(), cacheSizeBytes: -1 }), experimentalAutoDetectLongPolling: true, ignoreUndefinedProperties: true }); } catch (e) { console.warn('Firestore local cache unavailable', e); return getFirestore(fbApp); } })();",
  'app.js: Firestore keeps a local copy of your data (never cleared by itself)');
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
  'const wait = Math.max(0, 1000 - (Date.now() - splashStartedAt));',
  'app.js: the Velo splash shows for 1 second at every start');
js = replaceLiteral(js, 'enterApp({ onFirstLoad: hideSplash });',
  "enterApp({ onFirstLoad: () => { try { localStorage.setItem('velo:warm', '1'); } catch (e) {} hideSplash(); } });",
  'app.js: remember that this phone is signed in');
js = replaceLiteral(js, 'function pushLogout() {',
  "function pushLogout() {\n  try { localStorage.removeItem('velo:warm'); } catch (e) { /* ignore */ }",
  'app.js: forget it on log-out');

// ---- calls: ring the other person with a push notification (needs api/call-notify.js on the Velo server) ----
// the call push starts at the same moment as the call document is written (the server waits for the document to land)
js = replaceLiteral(js, "try { ref = await addDoc(collection(db, 'calls'), { from: state.me.uid,",
  "try { ref = doc(collection(db, 'calls')); callSt.id = ref.id; apiCall('/api/call-notify', { callId: ref.id }).catch(() => {}); await setDoc(ref, { from: state.me.uid,",
  'app.js: push notification for an outgoing call (sent while the call is being saved)');

// ---- calls: pressing cancel while the call is still being saved really cancels it (it used to keep ringing and end with "No answer")
js = replaceLiteral(js, "  callSt.id = ref.id;\n  watchCallDoc(ref.id);\n  callSt.ringTimeout = setTimeout(() => { if (!callSt.connected) { toast('No answer'); endCall('missed'); } }, 45000);\n  joinRoom().catch(handleCallError);",
  "  if (callSt.id !== ref.id || callSt.ended) return;                              // cancelled while the call was being saved: it is already marked cancelled, nothing more to start\n  watchCallDoc(ref.id);\n  callSt.ringTimeout = setTimeout(() => { if (callSt.id === ref.id && !callSt.connected) { toast('No answer'); endCall('missed'); } }, 45000);\n  joinRoom().catch(handleCallError);",
  'app.js: a cancelled call stops for real');
js = replaceLiteral(js, "catch (e) { console.error(e); toast('Could not start the call — check your connection.'); finishCall(); return; }",
  "catch (e) { console.error(e); if (callSt.id && ref && callSt.id !== ref.id) return; toast('Could not start the call — check your connection.'); finishCall(); return; }",
  'app.js: a failed call start never ends another call');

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
  "    window.__veloSentAt = Date.now();                                 // the thread scrolls down to the message you just sent\n" +
  "    setDoc(res, data).then(() => { try { pushAfterAdd(ref, res, data); } catch (e) { /* ignore */ } }).catch((err) => { console.error(err); try { toast('Message failed to send — check your connection.'); } catch (e) { /* ignore */ } });   // never waits for the server: the message shows at once, online or offline. Once it is really saved the push is asked for again if the early one did not get through\n" +
  "  } else res = await _addDoc(ref, data);",
  'app.js: sound when a message is sent + push while it is being saved');
js = replaceLiteral(js, 'function pushAfterAdd(ref, res, data) {',
  "function pushAfterAdd(ref, res, data) {\n  try { const seen = (window.__veloPushed = window.__veloPushed || new Set()); if (res && res.id) { if (seen.has(res.id)) return; seen.add(res.id); if (seen.size > 200) seen.delete(seen.values().next().value); } } catch (e) { /* ignore */ }",
  'app.js: never push the same message twice');
js = replaceLiteral(js, "apiCall('/api/notify', { chatId: m[1], messageId: res.id, appUrl: new URL('.', document.baseURI).href }).catch(() => {});",
  "apiCall('/api/notify', { chatId: m[1], messageId: res.id, to: chat ? (chat.participants || []).filter(p => p !== state.me.uid) : undefined, appUrl: new URL('.', document.baseURI).href }).catch((err) => { try { window.__veloPushed.delete(res.id); const tries = (window.__veloPushTry = window.__veloPushTry || {}); tries[res.id] = (tries[res.id] || 0) + 1; if (tries[res.id] <= 3 && !(err && (err.code === 'unauthorized' || err.code === 'forbidden'))) setTimeout(() => { try { pushAfterAdd(ref, res, data); } catch (e2) { /* ignore */ } }, 1500 * tries[res.id]); } catch (e) { /* ignore */ } });   // it did not get through (slow network, message not saved yet): try again a few times, and once more when the message is really saved",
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

// ---- v4.0: back up to the phone (shared/velo-backup.js is pasted into the backup section of app.js)
const backupSrc = path.join(here, 'velo-backup.js');
if (!fs.existsSync(backupSrc)) { console.error('Missing: ' + backupSrc); process.exit(2); }
const VELO_BACKUP = fs.readFileSync(backupSrc, 'utf8');
js = replaceLiteral(js, '// ----- restore -----\n', VELO_BACKUP + '\n// ----- restore -----\n', 'app.js: back up to the phone (progress pop-up, Back Up To switches)');
js = replaceLiteral(js, "byId('driveBackupBtn').addEventListener('click', backupToGoogleDrive);", "byId('driveBackupBtn').addEventListener('click', () => veloBackupNow(false));", 'app.js: Back Up Now uses the chosen destination');
js = replaceLiteral(js, 'if (!state.me || bk.busy || !bkDue()) return;', 'if (!state.me || bk.busy || !vbDest() || !bkDue()) return;', 'app.js: no automatic backup without a destination');
js = replaceLiteral(js, 'if (driveAccessToken && Date.now() < driveTokenExpiresAt) { backupToGoogleDrive(); return; }', 'if (vbAutoDirect()) { veloBackupNow(true); return; }', 'app.js: automatic backup runs by itself when nothing needs signing in');
js = replaceLiteral(js, "' backup is due. It only takes a moment and is saved to your own Google Drive.', () => backupToGoogleDrive(), 'Back Up', true);", "' backup is due. It only takes a moment and is saved ' + vbWhereText() + '.', () => veloBackupNow(true), 'Back Up', true);", 'app.js: backup-due question names the destination');
js = replaceLiteral(js, "m.where === 'device' ? 'Saved to this device.' : 'Safe in your Google Drive.'", "m.where === 'device' ? 'Saved on this phone.' : m.where === 'both' ? 'Saved on this phone and in your Google Drive.' : 'Safe in your Google Drive.'", 'app.js: last-backup line knows about the phone');

// ---- 4.0.0: chats and messages come from the phone's saved copy first (instant, also with no internet); the server only fills in what is new
js = replaceLiteral(js, "persistentSingleTabManager, getDocFromCache, doc,", "persistentSingleTabManager, getDocFromCache, getDocsFromCache, doc,", 'app.js: import getDocsFromCache');
js = replaceAllChecked(js, /try \{ const p = await getDoc\(doc\(db, 'veloUsers', otherUid\)\); if \(p\.exists\(\)\) contacts\[otherUid\]/g, "try { let p = null; try { p = await getDocFromCache(doc(db, 'veloUsers', otherUid)); } catch (e2) { p = null; } if (!p || !p.exists()) p = await getDoc(doc(db, 'veloUsers', otherUid)); if (p.exists()) contacts[otherUid]", 'app.js: contacts from the saved copy first', { min: 2, max: 2 });
js = replaceLiteral(js, "    const snap = await getDocs(query(collection(db, 'chats', chatId, 'messages'), orderBy('ts', 'asc'), limitToLast(60)));\n    let msgs = snap.docs.map(mapMsgDoc);", "    const mq = query(collection(db, 'chats', chatId, 'messages'), orderBy('ts', 'asc'), limitToLast(60));\n    let snap = null;\n    try { snap = await getDocsFromCache(mq); } catch (e2) { snap = null; }\n    if (!snap || snap.empty) snap = await getDocs(mq);          // nothing saved on the phone yet: ask the server once\n    let msgs = snap.docs.map(mapMsgDoc);", 'app.js: messages from the saved copy first');

// ---- 4.0.0: Velo links and "Share to Velo": picked up as soon as the chats are in (velo-incoming.inline.js is added to the end of app.js)
js = replaceLiteral(js, "if (onFirstLoad) onFirstLoad(); ensureMyNote(); }", "if (onFirstLoad) onFirstLoad(); ensureMyNote(); setTimeout(() => { try { if (window.veloIncoming) window.veloIncoming(); } catch (e) { /* ignore */ } }, 400); }", 'app.js: open a Velo link / shared item after sign-in');
js += fs.readFileSync(path.join(here, 'velo-incoming.inline.js'), 'utf8');

// ---- 4.0.0: Firebase comes from inside the app (vendor/firebase-*.js), never from the internet at start-up: instant and offline-proof
js = replaceAllChecked(js, /"https:\/\/www\.gstatic\.com\/firebasejs\/10\.13\.2\/firebase-(app|auth|firestore)\.js"/g, '"./vendor/firebase-10.13.2.js"', 'app.js: Firebase from inside the app', { min: 3, max: 3 });
{
  // every name the app imports must exist in the bundle (otherwise the page would not start)
  const bundle = fs.readFileSync(path.join(here, 'vendor', 'firebase-10.13.2.js'), 'utf8');
  const exp = bundle.match(/export\s*\{([^}]*)\}\s*;?\s*$/);
  const have = new Set((exp ? exp[1] : '').split(',').map((x) => x.trim().split(/\s+as\s+/).pop()).filter(Boolean));
  const need = [];
  for (const m of js.matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/vendor\/firebase-10\.13\.2\.js"/g)) {
    for (const part of m[1].split(',')) { const nm = part.trim().split(/\s+as\s+/)[0].trim(); if (nm) need.push(nm); }
  }
  const missing = need.filter((n) => !have.has(n));
  if (!have.size) fail('vendor/firebase-10.13.2.js — could not read its export list');
  else if (missing.length) fail('vendor/firebase-10.13.2.js is missing: ' + missing.join(', ') + ' (add them to shared/vendor/firebase-entry.js and rebuild, see shared/vendor/README.md)');
  else done.push(`app.js: all ${need.length} Firebase names exist in the bundled SDK`);
}
// ---- 4.0.0 polish: instant sending (temporary copy with a clock), open chat at the last message, select chats / messages, KS Velo button, theme bubble
js = replaceLiteral(js, 'renderThread({ forceScroll: firstSnap });',
  "veloRenderSoon(firstSnap || (Date.now() - (window.__veloSentAt || 0) < 2500));",
  'app.js: scroll down to the message you just sent (4.1.0: many updates in one frame draw the thread once)');
js = replaceLiteral(js, "let msgs = snap.docs.map(d => { const x = d.data({ serverTimestamps: 'estimate' }); return Object.assign({ id: d.id }, x, { ts: tsMillis(x.ts) }); });",
  "let msgs = snap.docs.map(d => { const x = d.data({ serverTimestamps: 'estimate' }); return Object.assign({ id: d.id }, x, { ts: tsMillis(x.ts), _pw: !!(d.metadata && d.metadata.hasPendingWrites) }); });",
  'app.js: know which messages are still being saved');
js = replaceLiteral(js, "function tickState(chat, m) {\n", "function tickState(chat, m) {\n  if (m._pending || m._pw) return 'pending';\n", 'app.js: clock tick while a message is being saved');
js = replaceLiteral(js, "  const svg = st === 'sent'\n",
  "  if (st === 'pending') return '<span class=\"ticks pending\"><svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.2\" stroke-linecap=\"round\" aria-label=\"Sending\"><circle cx=\"12\" cy=\"12\" r=\"8\"/><path d=\"M12 8v4l2.5 2\"/></svg></span>';\n  const svg = st === 'sent'\n",
  'app.js: clock icon for a message that is being sent');
js = replaceLiteral(js, "  showScreen('screen-chat');\n", "  showScreen('screen-chat');\n  try { velo4StickBottom(); } catch (e) { /* ignore */ }\n", 'app.js: opening a chat lands on the last message');
js = replaceLiteral(js, "byId('settingsBack').addEventListener('click', () => goBack('screen-account'));",
  "byId('settingsBack').addEventListener('click', () => { const t = window.__veloSettingsBack || 'screen-account'; window.__veloSettingsBack = null; goBack(t); });",
  'app.js: Settings opened from the menu goes back to the chats');
js = replaceLiteral(js, "$$('.drawer-item').forEach(item => {",
  "$$('.drawer-item').forEach(item => {\n  if (item.dataset.tab === 'screen-settings') item.addEventListener('click', () => { window.__veloSettingsBack = 'screen-main'; }, true);",
  'app.js: remember that Settings was opened from the menu');
// ---- 4.1.0: stay signed in (the login screens never show again after a crash / slow start; only after Log out)
js = replaceLiteral(js, "  if (!user) {\n    pushLogout();", "  if (!user) {\n    if (await velo4KeepSession()) return;\n    pushLogout();", 'app.js: no sign-in screen while this phone is signed in');
js = replaceLiteral(js, "  const hasProfile = !!(snap && snap.exists());\n  if (hasProfile) state.me = Object.assign({ uid: user.uid }, snap.data());",
  "  let hasProfile = !!(snap && snap.exists());\n  if (hasProfile) state.me = Object.assign({ uid: user.uid }, snap.data());\n  else if (failed && velo4HasSession(user.uid) && velo4Cached()) { state.me = velo4Cached(); hasProfile = true; failed = false; }",
  'app.js: open from the saved profile when the server cannot be reached');
js = replaceLiteral(js, "  if (authReady) return;\n  authReady = true;\n  const verified = localStorage.getItem('velo:verified:' + user.uid) === '1';",
  "  if (authReady) { velo4AuthBack(user); return; }\n  authReady = true;\n  const verified = localStorage.getItem('velo:verified:' + user.uid) === '1' || velo4HasSession(user.uid);",
  'app.js: a signed-in phone counts as verified');
js = replaceLiteral(js, "  else signOut(auth).catch(() => {});\n  hideSplash();", "  else { velo4SessionClear(); signOut(auth).catch(() => {}); }\n  hideSplash();", 'app.js: clear the saved sign-in when the account is really gone');
js = replaceLiteral(js, "    localStorage.setItem('velo:verified:' + state.me.uid, '1');\n", "    localStorage.setItem('velo:verified:' + state.me.uid, '1');\n    velo4SessionSet();\n", 'app.js: remember the sign-in on this phone');
js = replaceLiteral(js, "async function logoutAccount() {\n", "async function logoutAccount() {\n  velo4SessionClear();\n", 'app.js: Log out forgets the saved sign-in (the only way to see the login screens again)');
js = replaceLiteral(js, "        await deleteUser(auth.currentUser);\n", "        velo4SessionClear();\n        await deleteUser(auth.currentUser);\n", 'app.js: deleting the account forgets the saved sign-in');
// ---- 4.1.0: faster start and faster chats
js = replaceLiteral(js, "    if (!chats[chatId]._preloaded) await preloadMessages(chatId);",
  "    if (!chats[chatId]._preloaded) { if (first) await Promise.race([preloadMessages(chatId).catch(() => {}), new Promise((r) => setTimeout(r, 350))]); else await preloadMessages(chatId); }",
  'app.js: start-up never waits long for old messages (a chat fills in while you open it)');
js = replaceLiteral(js, "const splashStartedAt = Date.now();", "const splashStartedAt = Date.now() - Math.min(4000, Math.round(performance.now()));", 'app.js: the 1-second splash counts from the moment the app was launched');
js = replaceLiteral(js, "  state.renderedIds[chatId] = new Set();\n  if (state.editing &&", "  state.renderedIds[chatId] = new Set(); velo4ResetWin(chatId);\n  if (state.editing &&", 'app.js: a chat opens with its newest messages');
js += '\n' + fs.readFileSync(path.join(here, 'velo-app.js'), 'utf8');
// the empty "No channels yet" picture (a broken wire frame) becomes a megaphone
js = replaceLiteral(js, '<path d="M4 11a9 9 0 0 1 9-9"/><path d="M4 5a15 15 0 0 1 15 15"/><circle cx="5" cy="19" r="2"/>', '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>', 'app.js: channels empty picture');
fs.writeFileSync(appPath, js);

// index.html: the menu Settings opens Settings, KS Velo footer button gets the KS logo and becomes a button
{
  let h2 = fs.readFileSync(indexPath, 'utf8');
  h2 = replaceAllChecked(h2, /(<div class="drawer-item" )data-tab="screen-account">(\s*<span class="ic">[^]*?<\/span>Settings)/g, '$1data-tab="screen-settings">$2', 'index.html: menu Settings opens Settings', { min: 0, max: 1 });
  h2 = replaceLiteral(h2, '<div class="fi brand"><div class="circ">KS</div>KS Velo</div>', '<div class="fi brand" id="footKS" role="button" tabindex="0"><div class="circ"><img src="ks.png" alt="KS"></div>KS Velo</div>', 'index.html: KS logo on the KS Velo button');
  fs.writeFileSync(indexPath, h2);
}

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
