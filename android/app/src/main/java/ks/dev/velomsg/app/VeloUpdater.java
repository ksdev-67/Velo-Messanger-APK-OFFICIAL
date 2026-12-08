package ks.dev.velomsg.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.ConnectivityManager;
import android.util.Log;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import java.io.File;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/** Android side of the self-update (see VeloOta for how it works). */
final class VeloUpdater implements VeloOta.Env {
    private static final String PREFS = "velo_ota";
    private static final String CAP_PREFS = "CapWebViewSettings";     // where Capacitor keeps the folder it loads the web files from
    private static final String CAP_KEY = "serverBasePath";
    private final Context ctx;

    private VeloUpdater(Context c) { ctx = c.getApplicationContext() != null ? c.getApplicationContext() : c; }

    static VeloUpdater of(Context c) { return new VeloUpdater(c); }

    // ---- VeloOta.Env
    public File root() { return new File(ctx.getFilesDir(), "velo-ota"); }
    public String get(String key, String def) { return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(key, def); }
    public void put(String key, String value) {
        SharedPreferences.Editor e = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        if (value == null || value.isEmpty()) e.remove(key); else e.putString(key, value);
        e.commit();
    }
    public String appKey() { return ctx.getPackageName().endsWith(".velomsg.app") ? "velomsg" : "velobs"; }
    public String apkVersion() {
        try { PackageInfo p = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0); return p.versionName == null ? "0.0.0" : p.versionName; }
        catch (Throwable t) { return "0.0.0"; }
    }
    @SuppressWarnings("deprecation")
    public long apkCode() {
        try { PackageInfo p = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0); return p.versionCode; }
        catch (Throwable t) { return 0; }
    }
    public boolean unmetered() {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            return cm != null && cm.getActiveNetworkInfo() != null && cm.getActiveNetworkInfo().isConnected() && !cm.isActiveNetworkMetered();
        } catch (Throwable t) { return false; }
    }
    public long now() { return System.currentTimeMillis(); }
    public void setServerBasePath(String path) {
        SharedPreferences.Editor e = ctx.getSharedPreferences(CAP_PREFS, Context.MODE_PRIVATE).edit();
        e.putString(CAP_KEY, path == null ? "" : path);
        e.commit();
    }
    public void log(String m) { Log.i("VeloOta", m); }

    // ---- used by MainActivity / VeloBridge / the worker
    /** first thing in MainActivity.onCreate (before the page loads) */
    static void applyStaged(Context c) { VeloOta.applyStaged(of(c)); }

    static String webVersion(Context c) { return VeloOta.webVersion(of(c)); }

    /** the app is open / was just used: a downloaded update must wait 2 minutes after this */
    static void markUsed(Context c) { VeloOta.markUsed(of(c)); }

    static void booted(Context c) { VeloOta.booted(of(c)); }

    /** a check on a background thread (Settings "Check now" passes force = true) */
    static boolean checkAsync(final Context c, final boolean force) {
        if (VeloOta.isChecking()) return false;
        Thread t = new Thread(new Runnable() { public void run() { VeloOta.check(of(c), force); } }, "velo-ota-check");
        t.setDaemon(true);
        t.start();
        return true;
    }

    /** when the app comes to the front: look for an update if the last look was 12+ hours ago (Wi-Fi only) */
    static void maybeCheck(Context c) {
        try { if (VeloOta.due(of(c))) checkAsync(c, false); } catch (Throwable ignored) { /* never block the app */ }
    }

    /** every 12 hours, on Wi-Fi, even when the app is closed */
    static void schedule(Context c) {
        try {
            Constraints cons = new Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).setRequiresBatteryNotLow(true).build();
            PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(VeloUpdateWorker.class, 12, TimeUnit.HOURS).setConstraints(cons).build();
            WorkManager.getInstance(c.getApplicationContext()).enqueueUniquePeriodicWork("velo-ota", ExistingPeriodicWorkPolicy.KEEP, req);
        } catch (Throwable ignored) { /* updates still work when the app is opened */ }
    }

    /** JSON for the Settings screen */
    static String statusJson(Context c) {
        VeloUpdater u = of(c);
        try {
            JSONObject o = new JSONObject();
            o.put("apk", u.apkVersion());
            o.put("app", u.appKey());
            o.put("site", VeloOta.site);
            o.put("version", VeloOta.webVersion(u));
            o.put("active", u.get("active", ""));
            o.put("ready", u.get("ready", ""));
            o.put("last", Long.parseLong(u.get("last", "0")));
            o.put("result", u.get("lastResult", ""));
            o.put("checking", VeloOta.isChecking());
            JSONArray bad = new JSONArray();
            String b = u.get("bad", "");
            if (!b.isEmpty()) for (String s : b.split(",")) bad.put(s);
            o.put("bad", bad);
            return o.toString();
        } catch (Throwable t) { return "{}"; }
    }
}
