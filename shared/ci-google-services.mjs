#!/usr/bin/env node
/* =============================================================================
   ci-google-services.mjs — puts the right google-services.json into <app>/android/app/ before the build.

   Order of preference:
     1. <app>/google-services.json            (a file you committed to the repo)
     2. env GOOGLE_SERVICES_JSON              (GitHub secret; raw JSON or base64 of the file)
     3. a placeholder built from the Firebase web config in <app>/web/app.js
        -> the app still builds and runs, but Google sign-in shows "not set up" until you add the real file.

   The real file comes from Firebase console -> Project settings -> Your apps -> Android app
   (package ks.dev.velomsg.app / ks.dev.velobs.app) -> google-services.json.   It contains no private keys.

   usage:  node ../shared/ci-google-services.mjs --app-dir . --package ks.dev.velomsg.app
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';

const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : undefined; };
const appDir = path.resolve(arg('app-dir') || '.');
const pkg = arg('package');
if (!pkg) { console.error('--package is required'); process.exit(2); }

const out = path.join(appDir, 'android', 'app', 'google-services.json');
const repoFile = path.join(appDir, 'google-services.json');
const gh = (kind, msg) => console.log(`::${kind}::${msg}`);

function parseMaybeBase64(text) {
  const t = text.trim();
  if (t.startsWith('{')) return JSON.parse(t);
  return JSON.parse(Buffer.from(t, 'base64').toString('utf8'));
}

function validate(json, label) {
  const clients = Array.isArray(json.client) ? json.client : [];
  const mine = clients.find((c) => c?.client_info?.android_client_info?.package_name === pkg);
  if (!mine) {
    const have = clients.map((c) => c?.client_info?.android_client_info?.package_name).filter(Boolean);
    gh('error', `${label}: google-services.json has no Android app "${pkg}" (it has: ${have.join(', ') || 'none'}). Download the file for THIS package from Firebase.`);
    process.exit(1);
  }
  const oauth = mine.oauth_client || [];
  const web = oauth.find((o) => o.client_type === 3);
  const android = oauth.find((o) => o.client_type === 1);
  if (!web) gh('error', `${label}: no web OAuth client (client_type 3) in google-services.json. In Firebase -> Authentication -> Sign-in method, enable Google, then download the file again.`);
  if (!android) gh('warning', `${label}: no Android OAuth client (client_type 1). Add this build's SHA-1 to the Android app in Firebase and download google-services.json again, otherwise Google sign-in fails on the phone.`);
  if (!web) process.exit(1);
}

let source = '';
let json;

if (fs.existsSync(repoFile)) {
  json = JSON.parse(fs.readFileSync(repoFile, 'utf8'));
  source = 'repo file ' + path.relative(process.cwd(), repoFile);
  validate(json, source);
} else if ((process.env.GOOGLE_SERVICES_JSON || '').trim()) {
  try { json = parseMaybeBase64(process.env.GOOGLE_SERVICES_JSON); }
  catch (e) { gh('error', 'GOOGLE_SERVICES_JSON secret is not valid JSON/base64: ' + e.message); process.exit(1); }
  source = 'GitHub secret GOOGLE_SERVICES_JSON';
  validate(json, source);
} else {
  const js = fs.readFileSync(path.join(appDir, 'web', 'app.js'), 'utf8');
  const pick = (k) => (js.match(new RegExp(k + '\\s*:\\s*"([^"]+)"')) || [])[1];
  const num = pick('messagingSenderId'), projectId = pick('projectId'), bucket = pick('storageBucket'), apiKey = pick('apiKey');
  if (!num || !projectId || !apiKey) { gh('error', 'Could not read the Firebase web config from web/app.js to build a placeholder google-services.json'); process.exit(1); }
  const fakeWeb = `${num}-placeholder.apps.googleusercontent.com`;
  json = {
    project_info: { project_number: num, project_id: projectId, storage_bucket: bucket },
    client: [{
      client_info: { mobilesdk_app_id: `1:${num}:android:0000000000000000`, android_client_info: { package_name: pkg } },
      oauth_client: [{ client_id: fakeWeb, client_type: 3 }],
      api_key: [{ current_key: apiKey }],
      services: { appinvite_service: { other_platform_oauth_client: [{ client_id: fakeWeb, client_type: 3 }] } },
    }],
    configuration_version: '1',
  };
  source = 'PLACEHOLDER (no google-services.json found)';
  gh('warning', `No google-services.json for ${pkg}. Built with a placeholder: the app works, but Google sign-in will say it is not set up. Add the real file (see README step 2).`);
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(json, null, 2));
console.log(`google-services.json for ${pkg}: ${source}`);
