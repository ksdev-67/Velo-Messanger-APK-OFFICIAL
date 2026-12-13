package ks.dev.velomsg.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.res.AssetManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Android side of the file updates (see VeloRelease for the rules).
 *
 * The app reads the releases of ksdev-67/Velo-Updates (when it is opened, every 30 minutes while it is open, and every 3 hours in the
 * background). A release whose tag / title says "Messenger" or "Business" is for that app; its title is the version, its description is the
 * "New Things", and the files attached to it are the web files that changed. NO APK is downloaded or installed.
 *
 *  1. The files are saved quietly (no question, any network).
 *  2. When the release is due (at once, or at the "at" time of update.json / "Update at:" in its description) the app posts the notification
 *     "New update of Velo available" and starts a 14 second countdown (also shown inside the app).
 *  3. After 14 seconds the app builds on its own files: a copy of the files inside the APK with only the new files replaced, and loads it.
 *     A call that is going on is never cut: the switch waits until it is over.
 *  4. If the new files do not start, the previous ones are put back (see boot / rollback). A newly installed APK always wins over saved files.
 */
final class VeloUpdater {
    private static final String PREFS = "velo_upd";
    private static final String OLD_PREFS = "velo_ota";                    // earlier updaters
    private static final String CAP_PREFS = "CapWebViewSettings";          // where Capacitor keeps the folder it loads the web files from
    private static final String CAP_KEY = "serverBasePath";
    static final String CHANNEL = "velo_app_update";
    private static final String OLD_CHANNEL = "velo_updates";
    static final String EXTRA_OPEN = "velo_open_updates";
    private static final int NOTE_ID = 7001;
    private static final int MAX_TRIES = 2;                                // a new version that did not start this many times is put back
    private static final Object LOCK = new Object();

    private static volatile boolean checking = false, saving = false;
    private static volatile int progress = 0;
    static volatile boolean openUpdatesPending = false;
    private static volatile WeakReference<MainActivity> screen = new WeakReference<MainActivity>(null);
    private static final Handler ui = new Handler(Looper.getMainLooper());
    private static Runnable ticker = null;

    // the releases that were read last time (parsed again only when the saved list changed)
    private static List<VeloRelease.Rel> memRels = null;
    private static long memStamp = -1;

    private VeloUpdater() { }

    // ------------------------------------------------------------------ small helpers
    private static SharedPreferences sp(Context c) { return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    private static String get(Context c, String k) { return sp(c).getString(k, ""); }
    private static long num(Context c, String k) { try { return sp(c).getLong(k, 0L); } catch (Throwable t) { return 0L; } }
    private static void put(Context c, String k, String v) {
        SharedPreferences.Editor e = sp(c).edit();
        if (v == null || v.isEmpty()) e.remove(k); else e.putString(k, v);
        e.commit();
    }
    private static void putLong(Context c, String k, long v) { if (v == 0) sp(c).edit().remove(k).commit(); else sp(c).edit().putLong(k, v).commit(); }
    private static void log(String m) { Log.i("VeloUpdate", m); }

    static String appKey(Context c) { return c.getPackageName().endsWith(".velomsg.app") ? "velomsg" : "velobs"; }

    static String installedVersion(Context c) {
        try { PackageInfo p = c.getPackageManager().getPackageInfo(c.getPackageName(), 0); return p.versionName == null ? "0.0.0" : p.versionName; }
        catch (Throwable t) { return "0.0.0"; }
    }

    @SuppressWarnings("deprecation")
    private static long installedCode(Context c) {
        try {
            PackageInfo p = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
        } catch (Throwable t) { return 0; }
    }

    /** the version of the screens the app shows now: the updated files when there are some, otherwise the version of the APK */
    static String webVersion(Context c) {
        String v = get(c, "applied");
        return v.isEmpty() || VeloRelease.cmp(v, installedVersion(c)) <= 0 ? installedVersion(c) : v;
    }

    private static File root(Context c) { return new File(c.getApplicationContext().getFilesDir(), "velo-web"); }
    private static File cache(Context c) { return new File(c.getApplicationContext().getFilesDir(), "velo-web-files"); }

    private static void setBasePath(Context c, String path) {
        c.getApplicationContext().getSharedPreferences(CAP_PREFS, Context.MODE_PRIVATE).edit().putString(CAP_KEY, path == null ? "" : path).commit();
    }

    private static boolean csvHas(String csv, String x) {
        if (csv == null || csv.isEmpty() || x == null || x.isEmpty()) return false;
        for (String s : csv.split(",")) if (s.equals(x)) return true;
        return false;
    }

    private static void deleteTree(File f) { VeloRelease.deleteTree(f); }

    private static MainActivity activity() {
        MainActivity a = screen.get();
        return (a == null || a.isFinishing() || a.isDestroyed()) ? null : a;
    }

    // ------------------------------------------------------------------ app start
    /** first thing in MainActivity.onCreate (before the page loads): decides which folder the page is loaded from */
    static void boot(Context c) {
        try {
            Context a = c.getApplicationContext();
            // earlier updaters: the web-files test updater and the APK updater
            if (a.getSharedPreferences(OLD_PREFS, Context.MODE_PRIVATE).getAll().size() > 0) a.getSharedPreferences(OLD_PREFS, Context.MODE_PRIVATE).edit().clear().commit();
            deleteTree(new File(a.getFilesDir(), "velo-ota"));
            deleteTree(new File(a.getFilesDir(), "velo-update"));
            if (!get(a, "rel").isEmpty() || !get(a, "readyFile").isEmpty()) {      // keys of the APK updater
                SharedPreferences.Editor e = sp(a).edit();
                for (String k : new String[]{"rel", "readyFile", "readyVer", "autoTried", "installing", "used", "bad"}) e.remove(k);
                e.commit();
            }
            // a newly installed APK carries the newest files itself: saved update files are dropped
            long code = installedCode(a);
            if (num(a, "apkCode") != code) { dropOverlay(a); putLong(a, "apkCode", code); }
            String applied = get(a, "applied");
            if (!applied.isEmpty() && VeloRelease.cmp(applied, installedVersion(a)) <= 0) dropOverlay(a);
            // a new version is "on trial" until the page says it started; if it does not start MAX_TRIES times, the previous one is put back
            if ("1".equals(get(a, "trial"))) {
                long n = num(a, "trials") + 1;
                putLong(a, "trials", n);
                if (n > MAX_TRIES) rollback(a);
            }
            if (num(a, "applyAt") > 0 && System.currentTimeMillis() >= num(a, "applyAt")) switchNow(a);   // the 14 seconds ended while the app was closed
            String live = get(a, "live");
            File dir = live.isEmpty() ? null : new File(root(a), live);
            if (dir != null && new File(dir, "index.html").isFile()) setBasePath(a, dir.getAbsolutePath());
            else {
                if (!live.isEmpty()) { put(a, "live", ""); put(a, "applied", ""); put(a, "appliedSig", ""); }
                setBasePath(a, "");
            }
            tidy(a);
        } catch (Throwable t) {
            try { setBasePath(c, ""); } catch (Throwable ignored) { /* the APK's own files are used */ }
        }
    }

    private static void dropOverlay(Context a) {
        deleteTree(root(a));
        deleteTree(cache(a));
        SharedPreferences.Editor e = sp(a).edit();
        for (String k : new String[]{"live", "prev", "prevApplied", "prevSig", "applied", "appliedSig", "readyDir", "readyVer", "readySig", "trial", "trials", "applyAt", "applyVer", "bad", "justUpdated"}) e.remove(k);
        e.commit();
        setBasePath(a, "");
    }

    /** the new files did not start: the previous ones (or the APK's own) are used again */
    private static void rollback(Context a) {
        String badSig = get(a, "appliedSig"), badVer = get(a, "applied"), badDir = get(a, "live");
        String bad = get(a, "bad");
        if (!badSig.isEmpty() && !csvHas(bad, badSig)) put(a, "bad", bad.isEmpty() ? badSig : bad + "," + badSig);
        String prev = get(a, "prev");
        boolean ok = !prev.isEmpty() && new File(new File(root(a), prev), "index.html").isFile();
        put(a, "live", ok ? prev : "");
        put(a, "applied", ok ? get(a, "prevApplied") : "");
        put(a, "appliedSig", ok ? get(a, "prevSig") : "");
        for (String k : new String[]{"prev", "prevApplied", "prevSig", "trial", "trials", "applyAt", "applyVer"}) put(a, k, "");
        if (!badDir.isEmpty() && !badDir.equals(prev)) deleteTree(new File(root(a), badDir));
        put(a, "result", "Update " + badVer + " did not start, so the previous version was put back.");
        log("rolled back " + badVer);
    }

    /** removes folders that are not in use any more */
    private static void tidy(Context a) {
        File[] all = root(a).listFiles();
        if (all == null) return;
        String live = get(a, "live"), ready = get(a, "readyDir"), prev = "1".equals(get(a, "trial")) ? get(a, "prev") : "";
        for (File f : all) {
            String n = f.getName();
            if (n.equals(live) || n.equals(ready) || n.equals(prev)) continue;
            deleteTree(f);
        }
    }

    /** the page started with the new files: they are trusted now and the older folder can go */
    static void booted(Context a) {
        try {
            if (!"1".equals(get(a, "trial"))) return;
            for (String k : new String[]{"trial", "trials", "prev", "prevApplied", "prevSig"}) put(a, k, "");
            tidy(a);
        } catch (Throwable ignored) { /* nothing to do */ }
    }

    // ------------------------------------------------------------------ the screen that is open
    static void attach(MainActivity a) { screen = new WeakReference<MainActivity>(a); }
    static void detach(MainActivity a) { if (screen.get() == a) screen = new WeakReference<MainActivity>(null); }

    /** the app is in front: look at the releases now and then, and watch the clock for a scheduled update */
    static void onResume(final Context c) {
        try {
            maybeCheck(c);
            evaluateAsync(c);
            if (ticker != null) ui.removeCallbacks(ticker);
            if (num(c, "applyAt") > 0) scheduleFinish(c.getApplicationContext(), num(c, "applyAt"));    // the app was reopened during the 14 seconds
            ticker = new Runnable() {
                @Override public void run() {
                    try { evaluateAsync(c); if (VeloRelease.due(num(c, "last"), num(c, "lastTry"), System.currentTimeMillis())) checkAsync(c, false); } catch (Throwable ignored) { /* never block the app */ }
                    ui.postDelayed(this, 15000);
                }
            };
            ui.postDelayed(ticker, 15000);
        } catch (Throwable ignored) { /* never block the app */ }
    }

    static void onPause() { try { if (ticker != null) ui.removeCallbacks(ticker); ticker = null; } catch (Throwable ignored) { } }

    // ------------------------------------------------------------------ looking at GitHub
    static void maybeCheck(Context c) {
        try { if (VeloRelease.due(num(c, "last"), num(c, "lastTry"), System.currentTimeMillis())) checkAsync(c, false); } catch (Throwable ignored) { /* never block the app */ }
    }

    /** a look at the releases on a background thread. Returns false when one is already running. */
    static boolean checkAsync(final Context c, final boolean force) {
        synchronized (LOCK) { if (checking) return false; }
        Thread t = new Thread(new Runnable() { public void run() { check(c, force); } }, "velo-update-check");
        t.setDaemon(true);
        t.start();
        return true;
    }

    private static File releasesFile(Context a) { return new File(new File(a.getFilesDir(), "velo-web-info"), "releases.json"); }
    private static File controlsFile(Context a) { return new File(new File(a.getFilesDir(), "velo-web-info"), "controls.json"); }

    private static void writeAtomic(File f, String text) throws IOException {
        File dir = f.getParentFile();
        if (dir != null && !dir.isDirectory()) dir.mkdirs();
        File tmp = new File(f.getPath() + ".tmp");
        OutputStream os = new FileOutputStream(tmp);
        try { os.write(text.getBytes("UTF-8")); } finally { os.close(); }
        if (f.exists()) f.delete();
        if (!tmp.renameTo(f)) throw new IOException("could not save " + f.getName());
    }

    private static Map<Long, String> loadControls(Context a) {
        Map<Long, String> m = new HashMap<Long, String>();
        try {
            File f = controlsFile(a);
            if (!f.isFile()) return m;
            JSONObject o = new JSONObject(VeloRelease.readText(f, 1024 * 1024));
            java.util.Iterator<String> it = o.keys();
            while (it.hasNext()) { String k = it.next(); try { m.put(Long.parseLong(k), o.getString(k)); } catch (Throwable ignored) { } }
        } catch (Throwable ignored) { /* none yet */ }
        return m;
    }

    private static void saveControls(Context a, Map<Long, String> m, List<VeloRelease.Rel> keep) {
        try {
            JSONObject o = new JSONObject();
            for (VeloRelease.Rel r : keep) if (r.ctlId != 0 && m.containsKey(r.ctlId)) o.put(String.valueOf(r.ctlId), m.get(r.ctlId));
            writeAtomic(controlsFile(a), o.toString());
        } catch (Throwable ignored) { /* looked at again next time */ }
    }

    /** the saved releases for this app (no network) */
    private static synchronized List<VeloRelease.Rel> releases(Context a) {
        File f = releasesFile(a), cf = controlsFile(a);
        long stamp = (f.isFile() ? f.lastModified() + f.length() : 0) * 31 + (cf.isFile() ? cf.lastModified() + cf.length() : 0);
        if (memRels != null && stamp == memStamp) return memRels;
        List<VeloRelease.Rel> out = new ArrayList<VeloRelease.Rel>();
        try {
            if (f.isFile()) out = VeloRelease.parseReleases(VeloRelease.readText(f, VeloRelease.MAX_JSON), appKey(a), loadControls(a), TimeZone.getDefault());
        } catch (Throwable ignored) { /* nothing saved yet */ }
        memRels = out;
        memStamp = stamp;
        return out;
    }

    /** Looks at the releases, saves the files of newer ones (quietly), then decides if something is due. Runs on a background thread. */
    static void check(Context c, boolean force) {
        final Context a = c.getApplicationContext();
        synchronized (LOCK) { if (checking) return; checking = true; }
        try {
            long now = System.currentTimeMillis();
            if (!force && !VeloRelease.due(num(a, "last"), num(a, "lastTry"), now)) return;
            putLong(a, "lastTry", now);
            String json;
            try { json = VeloRelease.fetch(VeloRelease.api); }
            catch (IOException e) { put(a, "result", "Could not reach GitHub (" + e.getMessage() + ")."); return; }
            Object root;
            try { root = VeloRelease.Json.parse(json); } catch (RuntimeException e) { put(a, "result", "GitHub sent an answer Velo could not read."); return; }
            if (!(root instanceof List)) { put(a, "result", "GitHub sent an answer Velo could not read."); return; }
            writeAtomic(releasesFile(a), json);
            // the update.json of each release (the schedule)
            Map<Long, String> controls = loadControls(a);
            List<VeloRelease.Rel> rels = VeloRelease.parseReleases(json, appKey(a), controls, TimeZone.getDefault());
            boolean more = false;
            for (VeloRelease.Rel r : rels) {
                if (r.ctlId != 0 && !controls.containsKey(r.ctlId)) {
                    try { controls.put(r.ctlId, VeloRelease.fetch(r.ctlUrl)); more = true; } catch (IOException e) { log("update.json: " + e); }
                }
            }
            if (more) saveControls(a, controls, rels);
            putLong(a, "last", System.currentTimeMillis());
            put(a, "result", "");
            synchronized (VeloUpdater.class) { memRels = null; }
            rels = releases(a);
            // save the files of every release that is newer than the APK (also those that wait for their time)
            VeloRelease.Plan all = VeloRelease.plan(rels, installedVersion(a), Long.MAX_VALUE);
            if (all.has()) {
                saving = true;
                progress = 0;
                try {
                    VeloRelease.prefetch(all, cache(a), new VeloRelease.Progress() {
                        public void on(long done, long total) { progress = total > 0 ? (int) Math.min(100, done * 100 / total) : 0; }
                    });
                    VeloRelease.pruneCache(cache(a), all);
                } catch (IOException e) {
                    log("saving files failed: " + e);
                    put(a, "result", "Could not save the update files (" + e.getMessage() + "). Velo tries again later.");
                } finally { saving = false; progress = 0; }
            }
        } catch (Throwable t) {
            log("check failed: " + t);
            put(a, "result", "The update check failed.");
        } finally {
            synchronized (LOCK) { checking = false; }
        }
        evaluate(a);
    }

    // ------------------------------------------------------------------ is something due?
    static void evaluateAsync(final Context c) {
        Thread t = new Thread(new Runnable() { public void run() { evaluate(c); } }, "velo-update-eval");
        t.setDaemon(true);
        t.start();
    }

    private static boolean allSaved(Context a, VeloRelease.Plan p) {
        for (VeloRelease.Asset x : p.files.values()) {
            File f = VeloRelease.cacheFile(cache(a), x);
            if (!f.isFile() || f.length() != x.size) return false;
        }
        return true;
    }

    /** Needs no network: looks at the saved releases and the clock. Starts the notification + 14 second countdown when an update is due. */
    static void evaluate(Context c) {
        final Context a = c.getApplicationContext();
        try {
            synchronized (LOCK) {
                if (num(a, "applyAt") > 0) return;                                   // a countdown is already running
                long now = System.currentTimeMillis();
                List<VeloRelease.Rel> rels = releases(a);
                VeloRelease.Plan due = VeloRelease.plan(rels, installedVersion(a), now);
                // a release that waits for its time: come back then (even when the app is closed)
                if (due.held != null && !due.held.atBad && due.held.at > now) wake(a, due.held.at - now);
                if (!VeloRelease.needsApply(due, get(a, "applied"), get(a, "appliedSig"))) return;
                if (csvHas(get(a, "bad"), due.sig)) return;                           // these files did not start before
                if (!allSaved(a, due)) {                                                // not saved yet: look at GitHub again (not more often than every 5 minutes)
                    if (now - num(a, "lastTry") > VeloRelease.RETRY_AFTER_MS) checkAsync(a, true);
                    return;
                }
                begin(a, due, false);
            }
        } catch (Throwable t) { log("evaluate failed: " + t); }
    }

    private static VeloRelease.Base base(final Context a) {
        return new VeloRelease.Base() {
            @Override public void copyInto(File dir) throws IOException { copyAssets(a.getAssets(), "public", dir); }
        };
    }

    private static void copyAssets(AssetManager am, String path, File dst) throws IOException {
        String[] kids = am.list(path);
        if (kids == null || kids.length == 0) {
            InputStream in;
            try { in = am.open(path); } catch (FileNotFoundException e) { dst.mkdirs(); return; }      // an empty folder
            try {
                File parent = dst.getParentFile();
                if (parent != null) parent.mkdirs();
                OutputStream os = new FileOutputStream(dst);
                try {
                    byte[] buf = new byte[32768];
                    int n;
                    while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                } finally { os.close(); }
            } finally { in.close(); }
            return;
        }
        dst.mkdirs();
        for (String k : kids) copyAssets(am, path + "/" + k, new File(dst, k));
    }

    /** builds the folder from the saved files, then starts the countdown (manual = the person tapped "Update now": no countdown) */
    private static void begin(Context a, VeloRelease.Plan p, boolean manual) throws IOException {
        String name = "w-" + p.version + "-" + p.sig;
        if (!new File(new File(root(a), name), "index.html").isFile()) VeloRelease.assemble(root(a), name, p, cache(a), base(a));
        put(a, "readyDir", name);
        put(a, "readyVer", p.version);
        put(a, "readySig", p.sig);
        put(a, "applyVer", p.version);
        long at = System.currentTimeMillis() + (manual ? 0 : VeloRelease.COUNTDOWN_MS);
        putLong(a, "applyAt", at);
        if (!manual) {
            notifySoon(a, p.version, at);
            tellPage("window.veloUpdateSoon&&window.veloUpdateSoon({v:" + JSONObject.quote(p.version) + ",at:" + at + "})");
        }
        scheduleFinish(a, at);
    }

    // ------------------------------------------------------------------ the 14 seconds
    private static void scheduleFinish(final Context a, long at) {
        long wait = Math.max(0, at - System.currentTimeMillis());
        if (activity() != null) ui.postDelayed(new Runnable() { public void run() { finishAsync(a); } }, wait);
        try {                                                                      // and a job for when the app is closed
            OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(VeloApplyWorker.class)
                .setInitialDelay(wait + 1500, TimeUnit.MILLISECONDS)
                .setInputData(new Data.Builder().putString("kind", "finish").build()).build();
            WorkManager.getInstance(a).enqueueUniqueWork("velo-apply", ExistingWorkPolicy.REPLACE, req);
        } catch (Throwable ignored) { /* the timer above is enough while the app is open */ }
    }

    private static void wake(Context a, long delayMs) {
        try {
            OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(VeloApplyWorker.class)
                .setInitialDelay(Math.max(1000, delayMs + 500), TimeUnit.MILLISECONDS)
                .setInputData(new Data.Builder().putString("kind", "eval").build()).build();
            WorkManager.getInstance(a).enqueueUniqueWork("velo-wake", ExistingWorkPolicy.REPLACE, req);
        } catch (Throwable ignored) { /* the app also looks when it is opened */ }
    }

    private static void finishAsync(final Context c) {
        Thread t = new Thread(new Runnable() { public void run() { finish(c); } }, "velo-update-apply");
        t.setDaemon(true);
        t.start();
    }

    /** the countdown is over: switch to the new files (waits while a call is going on) */
    static void finish(Context c) {
        final Context a = c.getApplicationContext();
        try {
            synchronized (LOCK) {
                long at = num(a, "applyAt");
                if (at <= 0) return;                                               // done already (the timer and the job both call this)
                if (System.currentTimeMillis() + 800 < at) { scheduleFinish(a, at); return; }
            }
            final MainActivity m = activity();
            if (m != null) {
                if (VeloNotify.ringingCallId != null && !VeloNotify.ringingCallId.isEmpty()) { retryLater(a); return; }
                m.runOnUiThread(new Runnable() {
                    @Override public void run() {
                        try {
                            WebView w = m.getBridge() == null ? null : m.getBridge().getWebView();
                            if (w == null) { finishAsyncSwitch(a); return; }
                            w.evaluateJavascript("(function(){try{return !!(window.veloInCall&&window.veloInCall())}catch(e){return false}})()", new ValueCallback<String>() {
                                @Override public void onReceiveValue(String v) { if ("true".equals(v)) retryLater(a); else finishAsyncSwitch(a); }
                            });
                        } catch (Throwable t) { finishAsyncSwitch(a); }
                    }
                });
                return;
            }
            switchNow(a);
        } catch (Throwable t) { log("finish failed: " + t); }
    }

    private static void retryLater(final Context a) {
        tellPage("window.veloUpdateWait&&window.veloUpdateWait()");
        ui.postDelayed(new Runnable() { public void run() { finishAsync(a); } }, 10000);
        try {
            OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(VeloApplyWorker.class).setInitialDelay(15, TimeUnit.SECONDS)
                .setInputData(new Data.Builder().putString("kind", "finish").build()).build();
            WorkManager.getInstance(a).enqueueUniqueWork("velo-apply", ExistingWorkPolicy.REPLACE, req);
        } catch (Throwable ignored) { }
    }

    private static void finishAsyncSwitch(final Context a) {
        Thread t = new Thread(new Runnable() { public void run() { switchNow(a); } }, "velo-update-switch");
        t.setDaemon(true);
        t.start();
    }

    private static void switchNow(Context a) {
        final String path;
        final String ver;
        synchronized (LOCK) {
            if (num(a, "applyAt") <= 0) return;
            String dirName = get(a, "readyDir");
            File dir = dirName.isEmpty() ? null : new File(root(a), dirName);
            ver = get(a, "readyVer");
            if (dir == null || !new File(dir, "index.html").isFile()) {
                putLong(a, "applyAt", 0);
                put(a, "result", "The update files were not ready, so nothing changed. Velo tries again.");
                return;
            }
            if (!"1".equals(get(a, "trial"))) {                                     // keep the version that is known to work (or the APK's own files)
                put(a, "prev", get(a, "live"));
                put(a, "prevApplied", get(a, "applied"));
                put(a, "prevSig", get(a, "appliedSig"));
            }
            put(a, "live", dirName);
            put(a, "applied", ver);
            put(a, "appliedSig", get(a, "readySig"));
            put(a, "trial", "1");
            putLong(a, "trials", 0);
            for (String k : new String[]{"readyDir", "readyVer", "readySig", "applyVer"}) put(a, k, "");
            putLong(a, "applyAt", 0);
            put(a, "justUpdated", ver);
            put(a, "result", "Updated to version " + ver + ".");
            path = dir.getAbsolutePath();
            setBasePath(a, path);
        }
        notifyDone(a, ver);
        final MainActivity m = activity();
        if (m != null) {
            m.runOnUiThread(new Runnable() {
                @Override public void run() { try { m.getBridge().setServerBasePath(path); } catch (Throwable t) { log("reload failed: " + t); } }
            });
            watchNewPage(a);
        }
    }

    /** 25 seconds after the switch the new page must say it is running; if not, the previous files are put back at once */
    private static void watchNewPage(final Context a) {
        ui.postDelayed(new Runnable() {
            @Override public void run() {
                try {
                    if (!"1".equals(get(a, "trial"))) return;
                    final MainActivity m = activity();
                    if (m == null || m.getBridge() == null || m.getBridge().getWebView() == null) return;
                    m.getBridge().getWebView().evaluateJavascript("(window.__veloBooted===true)", new ValueCallback<String>() {
                        @Override public void onReceiveValue(String v) {
                            if ("true".equals(v)) return;
                            Thread t = new Thread(new Runnable() {
                                public void run() {
                                    String live;
                                    synchronized (LOCK) { rollback(a); live = get(a, "live"); setBasePath(a, live.isEmpty() ? "" : new File(root(a), live).getAbsolutePath()); }
                                    final String path = live.isEmpty() ? "" : new File(root(a), live).getAbsolutePath();
                                    final MainActivity m2 = activity();
                                    if (m2 != null) m2.runOnUiThread(new Runnable() { public void run() { try { if (path.isEmpty()) m2.getBridge().setServerAssetPath("public"); else m2.getBridge().setServerBasePath(path); } catch (Throwable ignored) { } } });
                                }
                            });
                            t.setDaemon(true);
                            t.start();
                        }
                    });
                } catch (Throwable ignored) { /* the next start decides */ }
            }
        }, 25000);
    }

    private static void tellPage(final String js) {
        try {
            final MainActivity m = activity();
            if (m == null) return;
            m.runOnUiThread(new Runnable() {
                @Override public void run() { try { WebView w = m.getBridge().getWebView(); if (w != null) w.evaluateJavascript(js, null); } catch (Throwable ignored) { } }
            });
        } catch (Throwable ignored) { /* the page also reads the status itself */ }
    }

    // ------------------------------------------------------------------ the buttons in App Updates
    /** "Update now": switch to everything that is waiting (also what is scheduled for later). Returns "" or a sentence for the person. */
    static String applyNow(Context c) {
        final Context a = c.getApplicationContext();
        try {
            synchronized (LOCK) {
                if (num(a, "applyAt") > 0) return "";
                VeloRelease.Plan all = VeloRelease.plan(releases(a), installedVersion(a), Long.MAX_VALUE);
                if (!VeloRelease.needsApply(all, get(a, "applied"), get(a, "appliedSig"))) return "There is no newer update.";
                if (csvHas(get(a, "bad"), all.sig)) return "These files did not start before, so they are not used.";
                if (!allSaved(a, all)) { if (System.currentTimeMillis() - num(a, "lastTry") > VeloRelease.RETRY_AFTER_MS) checkAsync(a, true); return "The files are still being saved. Try again in a moment."; }
                begin(a, all, true);
            }
            finishAsync(a);
            return "";
        } catch (Throwable t) {
            log("applyNow failed: " + t);
            return "Could not start the update: " + t.getMessage();
        }
    }

    // ------------------------------------------------------------------ notifications
    private static void ensureChannel(Context a, NotificationManager nm) {
        if (Build.VERSION.SDK_INT < 26) return;
        try { nm.deleteNotificationChannel(OLD_CHANNEL); } catch (Throwable ignored) { }
        NotificationChannel ch = new NotificationChannel(CHANNEL, "App updates", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("New updates of Velo");
        ch.setSound(null, null);
        ch.enableVibration(false);
        nm.createNotificationChannel(ch);
    }

    private static PendingIntent openIntent(Context a) {
        Intent open = a.getPackageManager().getLaunchIntentForPackage(a.getPackageName());
        if (open == null) return null;
        open.putExtra(EXTRA_OPEN, true);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(a, 7002, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** "New update of Velo available" + a countdown that runs down to the moment the update starts */
    private static void notifySoon(Context a, String ver, long at) {
        try {
            NotificationManager nm = (NotificationManager) a.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            ensureChannel(a, nm);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(a, CHANNEL) : new Notification.Builder(a);
            b.setSmallIcon(R.drawable.ic_stat_velo)
                .setContentTitle("New update of Velo available")
                .setContentText("Version " + ver + " - updating in 14 seconds")
                .setAutoCancel(false)
                .setOnlyAlertOnce(true);
            PendingIntent pi = openIntent(a);
            if (pi != null) b.setContentIntent(pi);
            if (Build.VERSION.SDK_INT < 26) b.setPriority(Notification.PRIORITY_HIGH);
            if (Build.VERSION.SDK_INT >= 24) b.setWhen(at).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true);
            nm.notify(NOTE_ID, b.build());
        } catch (Throwable ignored) { /* without the notification the update still happens */ }
    }

    private static void notifyDone(Context a, String ver) {
        try {
            NotificationManager nm = (NotificationManager) a.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            ensureChannel(a, nm);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(a, CHANNEL) : new Notification.Builder(a);
            b.setSmallIcon(R.drawable.ic_stat_velo)
                .setContentTitle("Velo is updated")
                .setContentText("Now on version " + ver)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true);
            PendingIntent pi = openIntent(a);
            if (pi != null) b.setContentIntent(pi);
            if (Build.VERSION.SDK_INT >= 26) b.setTimeoutAfter(8000);
            nm.notify(NOTE_ID, b.build());
        } catch (Throwable ignored) { /* nothing to do */ }
    }

    // ------------------------------------------------------------------ background job
    /** every 3 hours, even when the app is closed */
    static void schedule(Context c) {
        try {
            WorkManager wm = WorkManager.getInstance(c.getApplicationContext());
            wm.cancelUniqueWork("velo-upd");                                    // the APK updater's jobs
            wm.cancelUniqueWork("velo-ota");
            wm.cancelUniqueWork("velo-install");
            Constraints cons = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
            PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(VeloUpdateWorker.class, 3, TimeUnit.HOURS).setConstraints(cons).build();
            wm.enqueueUniquePeriodicWork("velo-files", ExistingPeriodicWorkPolicy.KEEP, req);
        } catch (Throwable ignored) { /* updates still work when the app is opened */ }
    }

    // ------------------------------------------------------------------ for the App Updates screen
    /** the version that was just switched to (once), so the page can say "Velo updated" */
    static String takeJustUpdated(Context c) {
        String v = get(c, "justUpdated");
        if (!v.isEmpty()) put(c, "justUpdated", "");
        return v;
    }

    /**
     * JSON: {app, apk, version, last, result, checking, saving, progress, state, applyAt, applyVer, heldVer, heldAt, heldBad, blockedVer, blockedNeeds,
     *        canNow, nowVer, releases:[{v,title,notes,date,files:[...],at,needs,live}]}
     * state: "applying" (the 14 seconds / waiting for a call to end), "saving", "checking", "scheduled", "needsapk", "idle"
     */
    static String statusJson(Context c) {
        try {
            Context a = c.getApplicationContext();
            String apk = installedVersion(a), ver = webVersion(a);
            long now = System.currentTimeMillis();
            List<VeloRelease.Rel> rels = releases(a);
            VeloRelease.Plan due = VeloRelease.plan(rels, apk, now);
            VeloRelease.Plan all = VeloRelease.plan(rels, apk, Long.MAX_VALUE);
            JSONObject o = new JSONObject();
            o.put("app", appKey(a));
            o.put("apk", apk);
            o.put("version", ver);
            o.put("last", num(a, "last"));
            o.put("result", get(a, "result"));
            o.put("checking", checking);
            o.put("saving", saving);
            o.put("progress", progress);
            long applyAt = num(a, "applyAt");
            o.put("applyAt", applyAt);
            o.put("applyVer", get(a, "applyVer"));
            if (due.held != null) { o.put("heldVer", due.held.version); o.put("heldAt", due.held.atBad ? 0 : due.held.at); o.put("heldBad", due.held.atBad); }
            VeloRelease.Rel blocked = due.blocked != null ? due.blocked : all.blocked;
            if (blocked != null) { o.put("blockedVer", blocked.version); o.put("blockedNeeds", blocked.needs); }
            boolean canNow = VeloRelease.needsApply(all, get(a, "applied"), get(a, "appliedSig")) && !csvHas(get(a, "bad"), all.sig);
            o.put("canNow", canNow && applyAt <= 0);
            o.put("nowVer", canNow ? all.version : "");
            String state = applyAt > 0 ? "applying" : saving ? "saving" : checking ? "checking" : due.held != null ? "scheduled" : blocked != null ? "needsapk" : "idle";
            o.put("state", state);
            JSONArray arr = new JSONArray();
            String applied = get(a, "applied");
            for (VeloRelease.Rel r : rels) {
                JSONObject x = new JSONObject();
                x.put("v", r.version);
                x.put("title", r.title);
                x.put("notes", r.notes);
                x.put("date", r.date);
                x.put("at", r.atBad ? 0 : r.at);
                x.put("needs", r.needs);
                JSONArray fl = new JSONArray();
                for (VeloRelease.Asset f : r.files) fl.put(f.path);
                x.put("files", fl);
                x.put("live", !applied.isEmpty() && VeloRelease.cmp(r.version, applied) <= 0 && VeloRelease.cmp(r.version, apk) > 0);
                arr.put(x);
            }
            o.put("releases", arr);
            return o.toString();
        } catch (Throwable t) { return "{}"; }
    }
}
