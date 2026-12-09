package ks.dev.velomsg.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Android side of the self-update (see VeloRelease for the rules).
 *
 * Every 12 hours (and when the app is opened) the app reads the releases of ksdev-67/Velo-Updates. A release whose tag / title / APK name says
 * "Messenger" or "Business" is for that app; its title is the version and its description is the "New Things". When the version is newer than
 * the installed one, the APK is downloaded on Wi-Fi, checked (same app, same signature, newer) and kept. It is installed by itself once the app
 * was not used for 2 minutes (Android may still ask for one tap on "Install"), or at once when the person taps Install.
 */
final class VeloUpdater {
    private static final String PREFS = "velo_upd";
    private static final String OLD_PREFS = "velo_ota";                    // the earlier web-files updater (4.0.0 test builds)
    private static final String CAP_PREFS = "CapWebViewSettings";          // where Capacitor keeps the folder it loads the web files from
    private static final String CAP_KEY = "serverBasePath";
    static final String CHANNEL = "velo_updates";
    static final String ACTION = "ks.dev.velomsg.app.UPDATE_INSTALL_STATUS";
    static final String EXTRA_OPEN = "velo_open_updates";
    private static final Object LOCK = new Object();
    private static volatile boolean checking = false, downloading = false;
    private static volatile int progress = 0;
    static volatile boolean openUpdatesPending = false;

    private VeloUpdater() { }

    // ------------------------------------------------------------------ small helpers
    private static SharedPreferences sp(Context c) { return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    private static String get(Context c, String k) { return sp(c).getString(k, ""); }
    private static long num(Context c, String k) { try { return sp(c).getLong(k, 0L); } catch (Throwable t) { return 0L; } }
    private static void put(Context c, String k, String v) {
        SharedPreferences.Editor e = sp(c).edit();
        if (v == null || v.isEmpty()) e.remove(k); else e.putString(k, v);
        e.apply();
    }
    private static void putLong(Context c, String k, long v) { sp(c).edit().putLong(k, v).apply(); }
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

    private static boolean unmetered(Context c) {
        try {
            ConnectivityManager cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE);
            return cm != null && cm.getActiveNetworkInfo() != null && cm.getActiveNetworkInfo().isConnected() && !cm.isActiveNetworkMetered();
        } catch (Throwable t) { return false; }
    }

    private static File dir(Context c) { return new File(c.getApplicationContext().getFilesDir(), "velo-update"); }

    private static boolean canInstall(Context c) {
        try { return Build.VERSION.SDK_INT < 26 || c.getPackageManager().canRequestPackageInstalls(); } catch (Throwable t) { return true; }
    }

    // ------------------------------------------------------------------ app start / use
    /** first thing when the app starts: removes finished or leftover update files, and any earlier web-files update (the APK carries the screens now) */
    static void cleanup(Context c) {
        try {
            SharedPreferences.Editor e = c.getApplicationContext().getSharedPreferences(CAP_PREFS, Context.MODE_PRIVATE).edit();
            e.putString(CAP_KEY, "");
            e.commit();
            c.getApplicationContext().getSharedPreferences(OLD_PREFS, Context.MODE_PRIVATE).edit().clear().apply();
            deleteTree(new File(c.getApplicationContext().getFilesDir(), "velo-ota"));
        } catch (Throwable ignored) { /* never block the app */ }
        try {
            String ready = get(c, "readyVer");
            String inst = installedVersion(c);
            if (!ready.isEmpty() && VeloRelease.cmp(ready, inst) <= 0) {          // the update is in: its file is not needed any more
                clearReady(c);
                put(c, "result", "Updated to version " + inst + ".");
                sp(c).edit().remove("installing").apply();
            }
            File d = dir(c);
            File[] fs = d.listFiles();
            String keep = get(c, "readyFile");
            if (fs != null) for (File f : fs) if (!f.getName().equals(keep) || keep.isEmpty()) f.delete();
        } catch (Throwable ignored) { /* never block the app */ }
    }

    private static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    private static void clearReady(Context c) {
        String name = get(c, "readyFile");
        if (!name.isEmpty()) new File(dir(c), name).delete();
        put(c, "readyVer", "");
        put(c, "readyFile", "");
    }

    /** the app is open / was just used: an update must wait 2 minutes after this */
    static void markUsed(Context c) { putLong(c, "used", System.currentTimeMillis()); }

    /** the app came to the front: nothing may be installed under the person's hands */
    static void onEnter(Context c) {
        markUsed(c);
        try { WorkManager.getInstance(c.getApplicationContext()).cancelUniqueWork("velo-install"); } catch (Throwable ignored) { }
    }

    /** the app was left: a downloaded update is installed 2 minutes from now (if the app is still not in use) */
    static void onLeave(Context c) {
        markUsed(c);
        try { if (hasReady(c)) scheduleInstall(c, VeloRelease.IDLE_BEFORE_INSTALL_MS + 5000); } catch (Throwable ignored) { }
    }

    static String webVersion(Context c) { return installedVersion(c); }

    // ------------------------------------------------------------------ checking
    /** a check on a background thread ("Check now" passes force = true) */
    static boolean checkAsync(final Context c, final boolean force) {
        if (checking) return false;
        Thread t = new Thread(new Runnable() { public void run() { check(c.getApplicationContext(), force); } }, "velo-update-check");
        t.setDaemon(true);
        t.start();
        return true;
    }

    /** when the app comes to the front: look for a new release if the last look was 12+ hours ago */
    static void maybeCheck(Context c) {
        try { if (VeloRelease.due(num(c, "last"), num(c, "lastTry"), System.currentTimeMillis())) checkAsync(c, false); } catch (Throwable ignored) { /* never block the app */ }
    }

    static void check(Context c, boolean force) {
        synchronized (LOCK) { if (checking) return; checking = true; }
        try {
            long now = System.currentTimeMillis();
            if (!force && !VeloRelease.due(num(c, "last"), num(c, "lastTry"), now)) return;
            putLong(c, "lastTry", now);
            List<VeloRelease.Rel> list;
            try {
                list = VeloRelease.parseReleases(VeloRelease.fetch(VeloRelease.api), appKey(c));
            } catch (IOException e) {
                put(c, "result", "Could not reach GitHub (" + e.getMessage() + "). Velo will try again later.");
                log("check failed: " + e.getMessage());
                return;
            }
            saveList(c, list);
            putLong(c, "last", System.currentTimeMillis());
            putLong(c, "lastTry", 0);
            VeloRelease.Rel best = VeloRelease.newestWithApk(list);
            String inst = installedVersion(c);
            if (best == null || !VeloRelease.isNewer(best.version, inst)) { put(c, "result", ""); return; }
            if (hasReady(c) && best.version.equals(get(c, "readyVer"))) { scheduleInstallIfIdle(c); return; }
            if (isBad(c, best)) return;
            if (unmetered(c)) downloadAndStage(c, best);
            else put(c, "result", "Version " + best.version + " is available. It downloads on Wi-Fi, or tap Download.");
        } finally { checking = false; }
    }

    private static boolean isBad(Context c, VeloRelease.Rel r) { return (r.version + "|" + r.apkId).equals(get(c, "bad")); }

    private static void saveList(Context c, List<VeloRelease.Rel> list) {
        try {
            JSONArray a = new JSONArray();
            int from = Math.max(0, list.size() - 40);
            for (int i = from; i < list.size(); i++) {
                VeloRelease.Rel r = list.get(i);
                JSONObject o = new JSONObject();
                o.put("v", r.version);
                o.put("title", r.title);
                o.put("notes", r.notes.length() > 4000 ? r.notes.substring(0, 4000) : r.notes);
                o.put("date", r.date);
                o.put("size", r.apkSize);
                o.put("id", r.apkId);
                o.put("url", r.apkUrl);
                o.put("name", r.apkName);
                o.put("digest", r.digest);
                a.put(o);
            }
            put(c, "rel", a.toString());
        } catch (Throwable ignored) { /* the old list stays */ }
    }

    private static VeloRelease.Rel newestSaved(Context c) {
        VeloRelease.Rel best = null;
        try {
            JSONArray a = new JSONArray(get(c, "rel").isEmpty() ? "[]" : get(c, "rel"));
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                VeloRelease.Rel r = new VeloRelease.Rel();
                r.version = o.optString("v");
                r.title = o.optString("title");
                r.apkSize = o.optLong("size");
                r.apkId = o.optLong("id");
                r.apkUrl = o.optString("url");
                r.apkName = o.optString("name");
                r.digest = o.optString("digest");
                if (r.hasApk() && (best == null || VeloRelease.cmp(r.version, best.version) > 0)) best = r;
            }
        } catch (Throwable ignored) { }
        return best;
    }

    // ------------------------------------------------------------------ downloading
    /** "Download" button: any network, because the person asked */
    static boolean downloadAsync(final Context c) {
        if (downloading || checking) return false;
        final VeloRelease.Rel best = newestSaved(c);
        if (best == null || !VeloRelease.isNewer(best.version, installedVersion(c))) return false;
        Thread t = new Thread(new Runnable() { public void run() { downloadAndStage(c.getApplicationContext(), best); } }, "velo-update-download");
        t.setDaemon(true);
        t.start();
        return true;
    }

    private static void downloadAndStage(Context c, VeloRelease.Rel r) {
        synchronized (LOCK) { if (downloading) return; downloading = true; }
        progress = 0;
        try {
            put(c, "result", "");
            File f;
            try {
                f = VeloRelease.download(r, dir(c), new VeloRelease.Progress() {
                    public void on(long done, long total) { progress = total > 0 ? (int) Math.min(99, done * 100 / total) : 0; }
                });
            } catch (IOException e) {
                put(c, "result", "Download failed: " + e.getMessage() + ". Velo will try again later.");
                log("download failed: " + e.getMessage());
                return;
            }
            String problem = validate(c, f, r);
            if (problem != null) {
                f.delete();
                put(c, "bad", r.version + "|" + r.apkId);
                put(c, "result", problem);
                log("rejected: " + problem);
                return;
            }
            put(c, "bad", "");
            put(c, "readyVer", r.version);
            put(c, "readyFile", f.getName());
            put(c, "autoTried", "");
            progress = 100;
            put(c, "result", "Version " + r.version + " is downloaded.");
            scheduleInstallIfIdle(c);
        } finally { downloading = false; }
    }

    /** null when the file is fine, otherwise what is wrong with it */
    @SuppressWarnings("deprecation")
    private static String validate(Context c, File f, VeloRelease.Rel r) {
        try {
            PackageManager pm = c.getPackageManager();
            int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo info = pm.getPackageArchiveInfo(f.getAbsolutePath(), flags);
            if (info == null) return "The file in release " + r.version + " is not a valid APK.";
            if (!c.getPackageName().equals(info.packageName)) return "The APK in release " + r.version + " is for " + info.packageName + ", not for this app. Check that it is the right APK (" + (appKey(c).equals("velomsg") ? "Messenger" : "Business") + ").";
            long code = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
            String inst = installedVersion(c);
            if (info.versionName != null && VeloRelease.parse(info.versionName) != null && VeloRelease.cmp(info.versionName, inst) <= 0)
                return "The APK in release " + r.version + " says it is still version " + info.versionName + ". Build it as " + r.version + " (Run workflow > app_version) and upload that APK.";
            if (code <= installedCode(c)) return "The APK in release " + r.version + " (build " + code + ") is not newer than the one on this phone (build " + installedCode(c) + "). Build it again so it gets a higher build number.";
            if (!sameSigner(c, info, flags)) return "The APK in release " + r.version + " is signed with a different key, so Android would refuse it. Build it from the same repository.";
            return null;
        } catch (Throwable t) {
            return null;                                   // cannot judge here: Android checks all of this again when installing
        }
    }

    @SuppressWarnings("deprecation")
    private static boolean sameSigner(Context c, PackageInfo apk, int flags) {
        try {
            PackageInfo cur = c.getPackageManager().getPackageInfo(c.getPackageName(), flags);
            Signature[] a = signers(apk), b = signers(cur);
            if (a == null || b == null || a.length == 0 || b.length == 0) return true;      // cannot tell: Android checks it when installing
            for (Signature x : a) for (Signature y : b) if (x.equals(y)) return true;
            return false;
        } catch (Throwable t) { return true; }
    }

    @SuppressWarnings("deprecation")
    private static Signature[] signers(PackageInfo p) {
        if (Build.VERSION.SDK_INT >= 28) {
            if (p.signingInfo == null) return null;
            return p.signingInfo.hasMultipleSigners() ? p.signingInfo.getApkContentsSigners() : p.signingInfo.getSigningCertificateHistory();
        }
        return p.signatures;
    }

    // ------------------------------------------------------------------ installing
    static boolean hasReady(Context c) {
        String name = get(c, "readyFile"), ver = get(c, "readyVer");
        if (name.isEmpty() || ver.isEmpty()) return false;
        if (!VeloRelease.isNewer(ver, installedVersion(c))) return false;
        return new File(dir(c), name).isFile();
    }

    private static void scheduleInstallIfIdle(Context c) {
        long used = num(c, "used"), now = System.currentTimeMillis();
        long wait = VeloRelease.idleEnough(used, now) ? 5000 : (VeloRelease.IDLE_BEFORE_INSTALL_MS - (now - used) + 5000);
        scheduleInstall(c, wait);
    }

    static void scheduleInstall(Context c, long delayMs) {
        try {
            OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(VeloInstallWorker.class).setInitialDelay(Math.max(1000, delayMs), TimeUnit.MILLISECONDS).build();
            WorkManager.getInstance(c.getApplicationContext()).enqueueUniqueWork("velo-install", ExistingWorkPolicy.REPLACE, req);
        } catch (Throwable ignored) { /* the person can still tap Install */ }
    }

    /** the 2-minute install job runs this: installs only when the app really was not used for 2 minutes */
    static void installIfIdle(Context c) {
        if (!hasReady(c)) return;
        long used = num(c, "used"), now = System.currentTimeMillis();
        if (!VeloRelease.idleEnough(used, now)) { scheduleInstall(c, VeloRelease.IDLE_BEFORE_INSTALL_MS - (now - used) + 5000); return; }
        String ver = get(c, "readyVer");
        if (ver.equals(get(c, "autoTried"))) return;               // tried once by itself: after that only when the person taps Install
        put(c, "autoTried", ver);
        install(c, false);
    }

    /** Install: starts Android's installer with the downloaded APK. Returns "" when it started, otherwise what the person should know. */
    static String install(Context c, boolean fromUser) {
        final Context app = c.getApplicationContext();
        try {
            if (!hasReady(app)) return "There is no downloaded update to install.";
            if (!canInstall(app)) {
                if (fromUser) {
                    try {
                        Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.getPackageName()));
                        s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        app.startActivity(s);
                    } catch (Throwable ignored) { }
                    return "Allow Velo to install updates, then come back and tap Install again.";
                }
                notifyReady(app, null);
                return "Velo needs your OK to install updates.";
            }
            File f = new File(dir(app), get(app, "readyFile"));
            PackageInstaller pi = app.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            p.setAppPackageName(app.getPackageName());
            p.setSize(f.length());
            if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);   // an update of this app may go in without a tap where Android allows it
            int id = pi.createSession(p);
            PackageInstaller.Session s = pi.openSession(id);
            try {
                OutputStream out = s.openWrite("velo-update.apk", 0, f.length());
                InputStream in = new FileInputStream(f);
                try {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    s.fsync(out);
                } finally { try { in.close(); } catch (IOException ignored) { } try { out.close(); } catch (IOException ignored) { } }
                Intent cb = new Intent(app, VeloInstallReceiver.class).setAction(ACTION);
                int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                PendingIntent pend = PendingIntent.getBroadcast(app, id, cb, fl);
                s.commit(pend.getIntentSender());
            } catch (Throwable t) {
                try { s.abandon(); } catch (Throwable ignored) { }
                throw t;
            } finally { try { s.close(); } catch (Throwable ignored) { } }
            putLong(app, "installing", System.currentTimeMillis());
            put(app, "result", "Installing version " + get(app, "readyVer") + "...");
            return "";
        } catch (Throwable t) {
            log("install failed: " + t);
            put(app, "result", "Could not start the install: " + t.getMessage());
            return "Could not start the install.";
        }
    }

    /** the installer says it needs the person (Install button) or that the install failed */
    static void installFailed(Context c, int status, String message) {
        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) put(c, "result", "The install was cancelled. Tap Install in App Updates when you are ready.");
        else put(c, "result", "Android could not install the update" + (message == null || message.isEmpty() ? "." : " (" + message + ")."));
        sp(c).edit().remove("installing").apply();
    }

    /** "Update ready - tap to install": confirm = Android's own confirm screen, or null to open the Updates screen in the app */
    static void notifyReady(Context c, Intent confirm) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "App updates", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("A new version of Velo is ready to install");
                nm.createNotificationChannel(ch);
            }
            PendingIntent pend;
            if (confirm != null) {
                pend = PendingIntent.getActivity(c, 7001, confirm, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            } else {
                Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
                if (open == null) return;
                open.putExtra(EXTRA_OPEN, true);
                open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                pend = PendingIntent.getActivity(c, 7002, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            }
            String ver = get(c, "readyVer");
            Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CHANNEL) : new Notification.Builder(c);
            b.setSmallIcon(R.drawable.ic_stat_velo)
                .setContentTitle("Velo update ready")
                .setContentText(ver.isEmpty() ? "Tap to install the new version" : "Version " + ver + " - tap to install")
                .setContentIntent(pend)
                .setAutoCancel(true);
            nm.notify(7001, b.build());
        } catch (Throwable ignored) { /* without a notification the Install button in App Updates still works */ }
    }

    // ------------------------------------------------------------------ 12-hourly job
    /** every 12 hours, even when the app is closed */
    static void schedule(Context c) {
        try {
            WorkManager wm = WorkManager.getInstance(c.getApplicationContext());
            wm.cancelUniqueWork("velo-ota");                                  // the earlier updater's job
            Constraints cons = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build();
            PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(VeloUpdateWorker.class, 12, TimeUnit.HOURS).setConstraints(cons).build();
            wm.enqueueUniquePeriodicWork("velo-upd", ExistingPeriodicWorkPolicy.KEEP, req);
        } catch (Throwable ignored) { /* updates still work when the app is opened */ }
    }

    // ------------------------------------------------------------------ for the Settings screen
    /** JSON: {app, apk, last, result, state, progress, checking, available, ready, canInstall, releases:[{v,title,notes,date,size,apk}]} */
    static String statusJson(Context c) {
        try {
            String inst = installedVersion(c);
            JSONObject o = new JSONObject();
            o.put("app", appKey(c));
            o.put("apk", inst);
            o.put("version", inst);
            o.put("last", num(c, "last"));
            o.put("result", get(c, "result"));
            o.put("checking", checking);
            o.put("canInstall", canInstall(c));
            JSONArray rels = new JSONArray();
            String newest = "";
            long newestSize = 0;
            try {
                JSONArray a = new JSONArray(get(c, "rel").isEmpty() ? "[]" : get(c, "rel"));
                for (int i = 0; i < a.length(); i++) {
                    JSONObject r = a.getJSONObject(i);
                    JSONObject x = new JSONObject();
                    x.put("v", r.optString("v"));
                    x.put("title", r.optString("title"));
                    x.put("notes", r.optString("notes"));
                    x.put("date", r.optString("date"));
                    x.put("size", r.optLong("size"));
                    boolean hasApk = !r.optString("url").isEmpty();
                    x.put("apk", hasApk);
                    rels.put(x);
                    if (hasApk && VeloRelease.isNewer(r.optString("v"), inst) && (newest.isEmpty() || VeloRelease.cmp(r.optString("v"), newest) > 0)) { newest = r.optString("v"); newestSize = r.optLong("size"); }
                }
            } catch (Throwable ignored) { }
            o.put("releases", rels);
            String ready = hasReady(c) ? get(c, "readyVer") : "";
            o.put("ready", ready);
            o.put("available", newest);
            o.put("availableSize", newestSize);
            o.put("bad", get(c, "bad"));
            String state = checking ? "checking" : downloading ? "downloading" : !ready.isEmpty() ? "ready" : !newest.isEmpty() ? "available" : "idle";
            if (num(c, "installing") > 0 && !ready.isEmpty() && System.currentTimeMillis() - num(c, "installing") < 120000) state = "installing";
            o.put("state", state);
            o.put("progress", progress);
            return o.toString();
        } catch (Throwable t) { return "{}"; }
    }
}
