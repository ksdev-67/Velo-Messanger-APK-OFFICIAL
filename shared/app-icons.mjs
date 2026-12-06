#!/usr/bin/env node
/* =============================================================================
   app-icons.mjs  -  lets the person change the Android app icon by long-pressing it.

   Usage (after `npx cap sync android`, before the Gradle build):
       npm install --no-save sharp
       node shared/app-icons.mjs --app . --sheet shared/icons/messenger-icons.jpg

   --sheet  a picture with 4 icons in a 2 x 2 grid: top-left = icon 1 (the default),
            top-right = icon 2, bottom-left = icon 3, bottom-right = icon 4.
   --app    the folder that holds android/ (default: current folder)

   What it adds to android/app/src/main
     * res/mipmap-(each size)/ic_velo_1 to 4 (+ adaptive-icon files)      the 4 launcher icons
     * AndroidManifest.xml: 4 <activity-alias> (one per icon, only one is on at a time),
                            VeloIconSwitchActivity, VeloIconsInit
     * java/<package>/VeloIcons, VeloIconSwitchActivity, VeloIconsInit
   Long-pressing the app icon / name then shows the 3 icons that are NOT in use;
   tapping one switches the icon on the phone.  The app's own code is not touched.
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : d; };
const appDir = path.resolve(arg('app', '.'));
const sheetPath = path.resolve(arg('sheet', ''));
const COUNT = 4;
const die = (m) => { console.error('\n✖ app-icons: ' + m); process.exit(1); };

let sharp;
try { sharp = (await import('sharp')).default; } catch { die('the "sharp" package is missing. Run: npm install --no-save sharp'); }
if (!arg('sheet')) die('missing --sheet <picture with the 4 icons>');
if (!fs.existsSync(sheetPath)) die('icon picture not found: ' + sheetPath);

const main = path.join(appDir, 'android/app/src/main');
const manifestPath = path.join(main, 'AndroidManifest.xml');
if (!fs.existsSync(manifestPath)) die('android project not found (run "npx cap sync android" first): ' + manifestPath);

// ---------------------------------------------------------------- package name (Java namespace)
function findNamespace() {
  for (const f of ['build.gradle', 'build.gradle.kts']) {
    const p = path.join(appDir, 'android/app', f);
    if (!fs.existsSync(p)) continue;
    const t = fs.readFileSync(p, 'utf8');
    const m = t.match(/\bnamespace\s*=?\s*["']([\w.]+)["']/) || t.match(/\bapplicationId\s*=?\s*["']([\w.]+)["']/);
    if (m) return m[1];
  }
  try { return JSON.parse(fs.readFileSync(path.join(appDir, 'capacitor.config.json'), 'utf8')).appId; } catch { /* ignore */ }
  const m = fs.readFileSync(manifestPath, 'utf8').match(/<manifest[^>]*\spackage="([\w.]+)"/);
  return m && m[1];
}
const NS = findNamespace();
if (!NS) die('could not work out the Android package name');

// ---------------------------------------------------------------- 1) cut the 4 icons out of the picture
const { data, info } = await sharp(sheetPath).flatten({ background: '#000000' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height;
function findTile(x0, y0, x1, y1) {            // bounding box of everything that is not (almost) black
  const cols = new Uint32Array(x1 - x0), rows = new Uint32Array(y1 - y0);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 3;
    if (Math.max(data[i], data[i + 1], data[i + 2]) > 18) { cols[x - x0]++; rows[y - y0]++; }
  }
  const first = (a) => a.findIndex((v) => v >= 6);
  const last = (a) => { for (let i = a.length - 1; i >= 0; i--) if (a[i] >= 6) return i; return -1; };
  const l = first(cols), r = last(cols), t = first(rows), b = last(rows);
  if (l < 0 || t < 0 || r - l < W / 5 || b - t < H / 6) return null;
  return { left: x0 + l, top: y0 + t, width: r - l + 1, height: b - t + 1 };
}
const quads = [[0, 0], [W >> 1, 0], [0, H >> 1], [W >> 1, H >> 1]];        // icon 1..4 = TL, TR, BL, BR
const tiles = quads.map(([x, y], i) => findTile(x, y, x + (W >> 1), y + (H >> 1)) || die(`could not find icon ${i + 1} in the picture (needs a 2 x 2 grid on a black background)`));
const inset = (t, p) => ({ left: t.left + p, top: t.top + p, width: t.width - 2 * p, height: t.height - 2 * p });   // drop the 1px dark fringe

const MASTER = 432;
const masters = [];
for (const t of tiles) masters.push(await sharp(sheetPath).flatten({ background: '#000000' }).extract(inset(t, 1)).resize(MASTER, MASTER, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer());

// ---------------------------------------------------------------- 2) icon files
const res = path.join(main, 'res');
const LEGACY = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };      // normal icon (Android 7 and older)
const ADAPT  = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };   // adaptive-icon layer (Android 8+), 108dp
const write = (rel, buf) => { const p = path.join(res, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, buf); };

for (let n = 1; n <= COUNT; n++) {
  const master = masters[n - 1];
  for (const [d, px] of Object.entries(LEGACY)) {
    const r = Math.round(px * 0.21);
    const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}"><rect width="${px}" height="${px}" rx="${r}" ry="${r}"/></svg>`);
    write(`mipmap-${d}/ic_velo_${n}.png`, await sharp(master).resize(px, px).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer());
  }
  // adaptive background: the whole picture sits in the middle (68dp of 108dp); the margin repeats its edge colours, softly blurred
  const cut = Math.round(MASTER * 0.06);
  const core = await sharp(master).extract({ left: cut, top: cut, width: MASTER - 2 * cut, height: MASTER - 2 * cut }).png().toBuffer();
  for (const [d, px] of Object.entries(ADAPT)) {
    const art = Math.round(px * 68 / 108), pad = Math.floor((px - art) / 2);
    const artBuf = await sharp(core).resize(art, art, { kernel: 'lanczos3' }).png().toBuffer();
    const back = await sharp(artBuf).extend({ top: pad, left: pad, bottom: px - art - pad, right: px - art - pad, extendWith: 'copy' }).blur(Math.max(1, px / 30)).png().toBuffer();
    write(`mipmap-${d}/ic_velo_${n}_bg.png`, await sharp(back).composite([{ input: artBuf, left: pad, top: pad }]).png().toBuffer());
  }
  const adaptive = `<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@mipmap/ic_velo_${n}_bg"/>\n    <foreground android:drawable="@android:color/transparent"/>\n</adaptive-icon>\n`;
  write(`mipmap-anydpi-v26/ic_velo_${n}.xml`, Buffer.from(adaptive));
}

// ---------------------------------------------------------------- 3) Java
const javaDir = path.join(main, 'java', ...NS.split('.'));
fs.mkdirSync(javaDir, { recursive: true });
const java = {
  'VeloIcons.java': `package ${NS};

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import java.util.ArrayList;
import java.util.List;

/** Switches the launcher icon (one activity-alias per icon) and keeps the long-press shortcuts up to date. Added by shared/app-icons.mjs */
public final class VeloIcons {
    public static final int COUNT = ${COUNT};
    static final String EXTRA = "velo_icon";

    private VeloIcons() {}

    private static ComponentName alias(Context c, int n) {
        String cls = VeloIcons.class.getName();
        return new ComponentName(c.getPackageName(), cls.substring(0, cls.lastIndexOf('.')) + ".VeloIconAlias" + n);
    }

    /** The icon number (1..COUNT) that is on the phone right now. */
    public static int current(Context c) {
        PackageManager pm = c.getPackageManager();
        for (int i = 1; i <= COUNT; i++) {
            int s = pm.getComponentEnabledSetting(alias(c, i));
            if (s == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                    || (s == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && i == 1)) return i;
        }
        return 1;
    }

    public static void apply(Context c, int n) {
        if (n < 1 || n > COUNT) return;
        PackageManager pm = c.getPackageManager();
        pm.setComponentEnabledSetting(alias(c, n), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);   // new one first, so one is always on
        for (int i = 1; i <= COUNT; i++) {
            if (i != n) pm.setComponentEnabledSetting(alias(c, i), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
        }
        publishShortcuts(c);
    }

    /** Long-press menu: the icons that are not in use. */
    public static void publishShortcuts(Context c) {
        try {
            int cur = current(c);
            List<ShortcutInfoCompat> list = new ArrayList<>();
            for (int i = 1; i <= COUNT; i++) {
                if (i == cur) continue;
                int icon = c.getResources().getIdentifier("ic_velo_" + i, "mipmap", c.getPackageName());
                Intent go = new Intent(c, VeloIconSwitchActivity.class).setAction(Intent.ACTION_VIEW).putExtra(EXTRA, i);
                ShortcutInfoCompat.Builder b = new ShortcutInfoCompat.Builder(c, "velo_icon_" + i)
                        .setShortLabel(i == 1 ? "Default icon" : "Icon " + i)
                        .setLongLabel(i == 1 ? "Switch to the default icon" : "Switch to icon " + i)
                        .setIntent(go)
                        .setRank(i);
                if (icon != 0) b.setIcon(IconCompat.createWithResource(c, icon));
                list.add(b.build());
            }
            ShortcutManagerCompat.setDynamicShortcuts(c, list);
        } catch (Throwable ignored) { /* shortcuts are a bonus - never crash the app */ }
    }
}
`,
  'VeloIconSwitchActivity.java': `package ${NS};

import android.app.Activity;
import android.os.Bundle;
import android.widget.Toast;

/** Opened by the long-press shortcuts: switches the icon, then closes at once (no screen). */
public class VeloIconSwitchActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        try {
            int n = getIntent().getIntExtra(VeloIcons.EXTRA, 0);
            if (n >= 1 && n <= VeloIcons.COUNT) {
                VeloIcons.apply(this, n);
                Toast.makeText(this, "App icon changed - it can take a few seconds to update", Toast.LENGTH_LONG).show();
            }
        } catch (Throwable ignored) { /* ignore */ }
        finish();
    }
}
`,
  'VeloIconsInit.java': `package ${NS};

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;

/** Runs when the app process starts: puts the icon shortcuts on the long-press menu (no change to MainActivity needed). */
public class VeloIconsInit extends ContentProvider {
    @Override
    public boolean onCreate() {
        final android.content.Context c = getContext();
        if (c != null) new Thread(new Runnable() { @Override public void run() { VeloIcons.publishShortcuts(c); } }).start();
        return true;
    }
    @Override public Cursor query(Uri u, String[] p, String s, String[] a, String o) { return null; }
    @Override public String getType(Uri u) { return null; }
    @Override public Uri insert(Uri u, ContentValues v) { return null; }
    @Override public int delete(Uri u, String s, String[] a) { return 0; }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { return 0; }
}
`,
};
for (const [f, text] of Object.entries(java)) fs.writeFileSync(path.join(javaDir, f), text);

// ---------------------------------------------------------------- 4) AndroidManifest.xml
let xml = fs.readFileSync(manifestPath, 'utf8');
if (xml.includes('VeloIconAlias1')) {
  console.log('· AndroidManifest.xml already has the icon aliases - left as it is');
} else {
  const actRe = /<activity\b(?:"[^"]*"|[^>"])*?(?:\/>|>[\s\S]*?<\/activity>)/g;
  const filterRe = /[ \t]*<intent-filter\b[\s\S]*?<\/intent-filter>[ \t]*\r?\n?/g;
  let target = null;
  xml = xml.replace(actRe, (act) => {
    if (target) return act;
    const hit = (act.match(filterRe) || []).find((f) => f.includes('android.intent.action.MAIN') && f.includes('android.intent.category.LAUNCHER'));
    if (!hit) return act;
    target = (act.match(/android:name="([^"]+)"/) || [])[1];
    return act.replace(hit, '');                                             // the aliases take over the launcher entry
  });
  if (!target) die('no launcher activity (MAIN + LAUNCHER) found in AndroidManifest.xml');
  const filter = '            <intent-filter>\n                <action android:name="android.intent.action.MAIN" />\n                <category android:name="android.intent.category.LAUNCHER" />\n            </intent-filter>\n';
  let add = '\n        <!-- ===== Velo app icons (added by shared/app-icons.mjs): long-press the app icon to switch ===== -->\n';
  for (let n = 1; n <= COUNT; n++) {
    add += `        <activity-alias\n            android:name="${NS}.VeloIconAlias${n}"\n            android:targetActivity="${target}"\n            android:enabled="${n === 1}"\n            android:exported="true"\n            android:icon="@mipmap/ic_velo_${n}"\n            android:roundIcon="@mipmap/ic_velo_${n}">\n${filter}        </activity-alias>\n`;
  }
  add += `        <activity\n            android:name="${NS}.VeloIconSwitchActivity"\n            android:exported="true"\n            android:theme="@android:style/Theme.NoDisplay"\n            android:excludeFromRecents="true"\n            android:noHistory="true"\n            android:taskAffinity="" />\n`;
  add += `        <provider\n            android:name="${NS}.VeloIconsInit"\n            android:authorities="\${applicationId}.veloicons"\n            android:exported="false" />\n`;
  if (!/<\/application>/.test(xml)) die('no </application> in AndroidManifest.xml');
  xml = xml.replace(/([ \t]*)<\/application>/, () => add + '    </application>');
  fs.writeFileSync(manifestPath, xml);
  console.log('· AndroidManifest.xml patched (launcher activity: ' + target + ')');
}

console.log(`✔ ${COUNT} app icons ready for ${NS}  (sheet: ${path.relative(process.cwd(), sheetPath)})`);
tiles.forEach((t, i) => console.log(`   · icon ${i + 1}: ${t.width}x${t.height} at ${t.left},${t.top}`));
