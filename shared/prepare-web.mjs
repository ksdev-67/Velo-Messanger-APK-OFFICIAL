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

// ---------------------------------------------------------------- index.html
const indexPath = path.join(wwwDir, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');

if (!html.includes('native-bridge.js')) {
  html = replaceAllChecked(html, /<head>/i, '<head>\n<script src="native-bridge.js"></script>', 'index.html: add native-bridge.js', { min: 1, max: 1 });
}
// the OneSignal WEB sdk cannot run in a WebView; the native plugin takes over (see native-bridge.js)
html = replaceAllChecked(html, /<script[^>]*OneSignalSDK\.page\.js[^>]*><\/script>[ \t]*\r?\n?/gi, '', 'index.html: remove OneSignal web SDK', { min: 0, max: 2 });
// phone-only layout: fill the WebView, no desktop frame, no --vh measuring (see velo-native.css above)
html = replaceAllChecked(html, /(<link[^>]*href="style\.css"[^>]*>)/gi, '$1\n<link rel="stylesheet" href="velo-native.css">', 'index.html: add velo-native.css', { min: 1, max: 1 });
// with viewport-fit=cover the page would draw under the status bar; Capacitor then pads it correctly without it
html = replaceAllChecked(html, /,\s*viewport-fit=cover/gi, '', 'index.html: drop viewport-fit=cover', { min: 0, max: 2 });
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
js = replaceLiteral(js, 'callSt.id = ref.id;',
  "callSt.id = ref.id;\n  apiCall('/api/call-notify', { callId: ref.id }).catch(() => {});",
  'app.js: push notification for an outgoing call');

// ---- calls: tapping the "is calling you" notification must open the ringing screen ----
js = replaceLiteral(js, "if (d.chatId) { pendingOpenChat = d.chatId; pendingOpenAt = Date.now(); tryOpenPending(); }",
  "if (d.chatId) { pendingOpenChat = d.chatId; pendingOpenAt = Date.now(); tryOpenPending(); }\n    if (d.type === 'call' && d.callId) openCallFromPush(String(d.callId), 0);",
  'app.js: tapping a call notification opens the call');
js = replaceLiteral(js, 'function tryOpenPending() {',
  "// A call push was tapped: open the ringing screen if that call is still ringing (the app may still be signing in).\n" +
  "async function openCallFromPush(callId, tries) {\n" +
  "  try {\n" +
  "    if (!state.me) { if (tries < 60) setTimeout(() => openCallFromPush(callId, tries + 1), 500); return; }\n" +
  "    if (callSt.id || callSt.role) return;                                    // a call screen is already up\n" +
  "    const s = await getDoc(doc(db, 'calls', callId));\n" +
  "    if (!s.exists()) return;\n" +
  "    const d = s.data();\n" +
  "    if (d.to !== state.me.uid) return;\n" +
  "    if (d.status === 'ringing' && Date.now() - tsMillis(d.createdAt) < 90000) incomingCall(callId, d);\n" +
  "    else toast('That call has already ended');\n" +
  "  } catch (e) { /* ignore */ }\n" +
  "}\n" +
  "function tryOpenPending() {",
  'app.js: open a call from its notification');
js = replaceLiteral(js, "if (callSt.id || callSt.role) { updateDoc(doc(db, 'calls', id), { status: 'busy' }).catch(() => {}); return; }",
  "if (callSt.id === id) return;                                                // same call already showing (push tap + live listener)\n  if (callSt.id || callSt.role) { updateDoc(doc(db, 'calls', id), { status: 'busy' }).catch(() => {}); return; }",
  'app.js: never mark the call you are looking at as busy');
js = replaceLiteral(js, 'gain.gain.value = 0.06;',
  "gain.gain.value = kind === 'in' ? 0.35 : 0.06;                                // the incoming ring must be easy to hear",
  'app.js: louder incoming ring');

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
