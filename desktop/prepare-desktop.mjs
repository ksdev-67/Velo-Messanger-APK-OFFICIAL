#!/usr/bin/env node
/* ======================================================================
   prepare-desktop.mjs  -  turns the phone web app (<repo>/www, made by shared/prepare-web.mjs)
   into the folder the Windows app loads (desktop/app/web), and writes the files the Rust
   crates need (tauri.conf.json for the app and the installer, signin.html, icons).

   Usage (repo root):
       node shared/prepare-web.mjs --app .
       node desktop/prepare-desktop.mjs

   Every patch is checked: if app.js changes so much that a patch no longer matches,
   the build STOPS with a clear message instead of producing a broken app.
   ====================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const brand = JSON.parse(fs.readFileSync(path.join(here, 'brand.json'), 'utf8'));
const www = path.join(repo, 'www');
const out = path.join(here, 'app', 'web');
const problems = [];
const done = [];

if (!fs.existsSync(path.join(www, 'index.html'))) {
  console.error('Missing www/ - run: node shared/prepare-web.mjs --app .  first');
  process.exit(2);
}

/* ---------------------------------------------------------------- copy www -> desktop/app/web */
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
// Android-only files: the phone bridge, the file updater (desktop updates come later), launcher icons, OneSignal web worker
const DROP = new Set(['native-bridge.js', 'velo-updater.js', 'velo-appicon.js', 'app-icons', 'OneSignalSDKWorker.js']);
function copyDir(from, to) {
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    if (DROP.has(ent.name) && from === www) continue;
    const a = path.join(from, ent.name), b = path.join(to, ent.name);
    if (ent.isDirectory()) { fs.mkdirSync(b, { recursive: true }); copyDir(a, b); }
    else fs.copyFileSync(a, b);
  }
}
copyDir(www, out);
fs.copyFileSync(path.join(here, 'bridge', 'desktop-bridge.js'), path.join(out, 'desktop-bridge.js'));
fs.copyFileSync(path.join(here, 'bridge', 'desktop.css'), path.join(out, 'desktop.css'));
// the logo is shown at 96px at most, so a small copy replaces the large launcher picture (same file name)
const logoName = fs.existsSync(path.join(www, 'icon.png')) ? 'icon.png' : 'mainimg.png';
fs.copyFileSync(path.join(here, 'assets', 'logo-256.png'), path.join(out, logoName));

/* ---------------------------------------------------------------- helpers */
const fail = (m) => problems.push(m);
function literal(text, from, to, label) {
  const n = text.split(from).length - 1;
  if (n !== 1) { fail(`${label} - expected exactly 1 match, found ${n}`); return text; }
  done.push(label);
  return text.replace(from, to);
}
function regex(text, re, to, label, { min = 1, max = Infinity } = {}) {
  const m = text.match(re); const n = m ? m.length : 0;
  if (n < min || n > max) { fail(`${label} - expected ${min}..${max} match(es), found ${n}`); return text; }
  done.push(`${label} (${n})`);
  return text.replace(re, to);
}

/* ---------------------------------------------------------------- index.html */
const idx = path.join(out, 'index.html');
let html = fs.readFileSync(idx, 'utf8');
html = regex(html, /<script src="native-bridge\.js"><\/script>\s*/, '<script src="desktop-bridge.js"></script>\n', 'index: desktop bridge instead of the phone bridge');
html = regex(html, /<script src="velo-appicon\.js"[^>]*><\/script>\s*/, '', 'index: no launcher-icon script');
html = regex(html, /<script src="velo-updater\.js"[^>]*><\/script>\s*/, '', 'index: no phone file-updater script');
html = literal(html, '<link rel="stylesheet" href="velo-glass.css">', '<link rel="stylesheet" href="velo-glass.css">\n<link rel="stylesheet" href="desktop.css">', 'index: desktop stylesheet');
html = regex(html, /<link rel="apple-touch-icon"[^>]*>\s*/, '', 'index: no apple icon', { min: 0 });
// "App Updates" row (phone file updates). Desktop updates are added later.
html = regex(html, /<button class="action-row" id="openUpdatesRow"[\s\S]*?<\/button>\s*/, '', 'settings: no phone App Updates row');
html = regex(html, /Browser Notifications/g, 'Desktop Notifications', 'settings: Desktop Notifications label', { min: 0 });
fs.writeFileSync(idx, html);

/* ---------------------------------------------------------------- app.js */
const appJs = path.join(out, 'app.js');
let js = fs.readFileSync(appJs, 'utf8');
js = literal(js, "function isDesktop() { return false; }   // phone app screen: one phone-sized layout, no desktop layout",
  "function isDesktop() { return true; }   // Windows app: lists on the left, the open chat on the right", 'app.js: desktop layout on');
js = regex(js, /'Push is not set up for this website yet, so alerts only show while ' \+ APP_NAME \+ ' is open\.'/, "'Alerts show while ' + APP_NAME + ' is open or running in the tray.'", 'app.js: desktop alert text', { min: 0 });
fs.writeFileSync(appJs, js);

/* ---------------------------------------------------------------- style.css: the phone-only lock */
const cssPath = path.join(out, 'style.css');
let css = fs.readFileSync(cssPath, 'utf8');
css = regex(css, /\.desk-empty, #screen-empty \{ display: none !important; \}/, '/* desktop: the empty pane is shown */', 'style.css: show the empty pane');
fs.writeFileSync(cssPath, css);

/* ---------------------------------------------------------------- velo-native.css: keep blur on a PC */
const nat = path.join(out, 'velo-native.css');
let ncss = fs.readFileSync(nat, 'utf8');
ncss = regex(ncss, /\*, \*::before, \*::after \{ -webkit-backdrop-filter: none !important; backdrop-filter: none !important; \}/, '/* desktop: blur effects stay on */', 'velo-native.css: blur stays on');
ncss = regex(ncss, /\.bg-decor, \.dot-field, \.fp-bg \{ display: none !important; \}/, '.fp-bg { display: none !important; }', 'velo-native.css: background decor stays on');
ncss = regex(ncss, /#googleWaitModal \{ display: none !important; \}/, '/* desktop: the "continue in your browser" card is shown */', 'velo-native.css: Google waiting card stays');
fs.writeFileSync(nat, ncss);

/* ---------------------------------------------------------------- sign-in page for the browser (Firebase config comes from app.js) */
const cfgM = /const firebaseConfig = (\{[\s\S]*?\});/.exec(js);
if (!cfgM) fail('app.js: firebaseConfig not found');
const fbVersion = (/firebasejs\/(\d+\.\d+\.\d+)\//.exec(fs.readFileSync(path.join(www, 'app.js'), 'utf8')) || [])[1] || '10.13.2';
let signin = fs.readFileSync(path.join(here, 'app', 'signin.template.html'), 'utf8');
signin = signin.replace('/*FIREBASE_CONFIG*/{}', cfgM ? cfgM[1] : '{}').replaceAll('{{FB}}', fbVersion).replaceAll('{{TITLE}}', brand.title);
fs.writeFileSync(path.join(here, 'app', 'src', 'signin.html'), signin);

/* ---------------------------------------------------------------- tauri.conf.json (app + installer) */
const appConf = {
  $schema: 'https://schema.tauri.app/config/2',
  productName: brand.title,
  version: brand.version,
  identifier: brand.id,
  build: { frontendDist: './web' },
  app: {
    withGlobalTauri: true,
    windows: [{
      label: 'main', title: brand.title, width: 1180, height: 780, minWidth: 940, minHeight: 600,
      center: true, resizable: true, visible: false, theme: 'Dark', backgroundColor: '#050914',
      useHttpsScheme: true, dragDropEnabled: false
    }],
    security: { csp: null }
  },
  bundle: { active: false, icon: ['icons/icon.ico', 'icons/icon.png'] }
};
fs.writeFileSync(path.join(here, 'app', 'tauri.conf.json'), JSON.stringify(appConf, null, 2));
const setupConf = {
  $schema: 'https://schema.tauri.app/config/2',
  productName: brand.title + ' Setup',
  version: brand.version,
  identifier: brand.id + '.setup',
  build: { frontendDist: './ui' },
  app: {
    withGlobalTauri: true,
    windows: [{
      label: 'main', title: brand.title + ' Setup', width: 780, height: 520, resizable: false, maximizable: false,
      center: true, decorations: false, visible: false, backgroundColor: '#050914', shadow: true, useHttpsScheme: true,
      create: false /* the installer creates its window in code (own temp web-view folder) */
    }],
    security: { csp: null }
  },
  bundle: { active: false, icon: ['icons/icon.ico', 'icons/icon.png'] }
};
fs.writeFileSync(path.join(here, 'setup', 'tauri.conf.json'), JSON.stringify(setupConf, null, 2));
fs.copyFileSync(path.join(here, 'assets', 'logo-256.png'), path.join(here, 'setup', 'ui', 'logo.png'));
fs.writeFileSync(path.join(here, 'setup', 'ui', 'brand.js'), 'window.VELO_BRAND = ' + JSON.stringify(brand) + ';\n');

if (problems.length) {
  console.error('\nprepare-desktop FAILED:\n  - ' + problems.join('\n  - '));
  process.exit(1);
}
console.log('prepare-desktop OK\n  ' + done.join('\n  '));
