package ks.dev.velomsg.app;

import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.webkit.JavascriptInterface;

/** window.VeloAndroid inside the web page (see shared/native-bridge.js). */
public class VeloBridge {
    private final MainActivity act;

    public VeloBridge(MainActivity act) { this.act = act; }

    /** a Velo link or "Share to Velo" that opened the app, once ("" = none): see VeloIncoming */
    @JavascriptInterface
    public String takeIncoming() { return VeloIncoming.take(); }

    /** one of the shared files as JSON with base64 data (see VeloIncoming.file) */
    @JavascriptInterface
    public String incomingFile(int index) { return VeloIncoming.file(act, index); }

    /** JSON of a call the user opened / answered / declined from a notification, once ("" = none). */
    @JavascriptInterface
    public String takePendingCall() {
        String s = VeloNotify.pendingCall;
        VeloNotify.pendingCall = "";
        return s == null ? "" : s;
    }

    /** true while the notification is ringing this call, so the page must not ring as well. */
    @JavascriptInterface
    public boolean isCallRinging(String id) {
        return id != null && !id.isEmpty() && id.equals(VeloNotify.ringingCallId);
    }

    @JavascriptInterface
    public void cancelCall(String id) { VeloNotify.cancelCall(act, id); }

    /** the call screen is closed: stop showing the app over the lock screen */
    @JavascriptInterface
    public void callEnded() {
        act.runOnUiThread(new Runnable() { public void run() { act.showOverLockScreen(false); } });
    }

    @JavascriptInterface
    public void minimize() {
        act.runOnUiThread(new Runnable() { public void run() { act.moveTaskToBack(true); } });
    }

    /** Android 14+: the "full-screen notifications" switch for this app can be off. */
    @JavascriptInterface
    public boolean canFullScreen() {
        try {
            if (Build.VERSION.SDK_INT < 34) return true;
            NotificationManager nm = (NotificationManager) act.getSystemService(Context.NOTIFICATION_SERVICE);
            return nm == null || nm.canUseFullScreenIntent();
        } catch (Throwable t) { return true; }
    }

    /** Asks once (with a short explanation) and opens the Android switch for full-screen call alerts. */
    @JavascriptInterface
    public void askFullScreenOnce() {
        act.runOnUiThread(new Runnable() {
            public void run() {
                try {
                    if (canFullScreen()) return;
                    final SharedPreferences sp = act.getSharedPreferences("velo", Context.MODE_PRIVATE);
                    if (sp.getBoolean("askedFullScreen", false)) return;
                    sp.edit().putBoolean("askedFullScreen", true).apply();
                    new AlertDialog.Builder(act)
                            .setTitle("Show incoming calls on the lock screen")
                            .setMessage("Allow full-screen notifications so a call opens the call screen even when your phone is locked.")
                            .setNegativeButton("Not now", null)
                            .setPositiveButton("Open settings", new android.content.DialogInterface.OnClickListener() {
                                public void onClick(android.content.DialogInterface d, int w) {
                                    try {
                                        Intent i = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + act.getPackageName()));
                                        act.startActivity(i);
                                    } catch (Throwable ignored) { }
                                }
                            }).show();
                } catch (Throwable ignored) { }
            }
        });
    }

    // ------------------------------------------------------------------ notification sounds (Settings > Notifications)
    private final Handler main = new Handler(Looper.getMainLooper());
    private Ringtone playing;            // a short tone (message sound / preview)
    private Ringtone ringing;            // the looping ringtone of a call while the app is open
    private Runnable stopPlaying, relooper;

    /** "default" | "velo" | "custom"  (kind = "msg" or "call") */
    @JavascriptInterface
    public String soundMode(String kind) { return VeloNotify.soundMode(act, "call".equals(kind)); }

    /** text for the Settings row: "Phone default", "Velo" or the name of the sound the person picked */
    @JavascriptInterface
    public String soundLabel(String kind) { return VeloNotify.soundLabel(act, "call".equals(kind)); }

    /** Settings > Notifications > "Notification check": what the phone does with Velo's notifications */
    @JavascriptInterface
    public String notifyStatus() { return VeloNotify.status(act); }

    /** shows a test notification through the same channel real messages use; returns a sentence about the result */
    @JavascriptInterface
    public String testNotification() { return VeloNotify.test(act); }

    /** Opens the "choose a sound" list: Phone default / Velo / Choose from phone. */
    @JavascriptInterface
    public void chooseSound(final String kind) {
        act.runOnUiThread(new Runnable() {
            public void run() {
                try {
                    final boolean call = "call".equals(kind);
                    String mode = VeloNotify.soundMode(act, call);
                    int checked = "velo".equals(mode) ? 1 : "custom".equals(mode) ? 2 : 0;
                    String[] items = new String[] { "Phone default", "Velo", "Choose from phone\u2026" };
                    new AlertDialog.Builder(act)
                            .setTitle(call ? "Call ringtone" : "Notification sound")
                            .setSingleChoiceItems(items, checked, new DialogInterface.OnClickListener() {
                                public void onClick(DialogInterface d, int which) {
                                    d.dismiss();
                                    if (which == 2) { act.pickSound(call); return; }
                                    VeloNotify.setSoundChoice(act, call, which == 1 ? "velo" : "default");
                                    VeloNotify.ensureChannels(act);
                                    preview(call);
                                    act.soundChangedPage();
                                }
                            })
                            .setNegativeButton("Cancel", null)
                            .show();
                } catch (Throwable ignored) { }
            }
        });
    }

    private Ringtone makeTone(boolean call, double volume) {
        try {
            Ringtone r = RingtoneManager.getRingtone(act, VeloNotify.soundUri(act, call));
            if (r == null) return null;
            r.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(call ? AudioAttributes.USAGE_NOTIFICATION_RINGTONE : AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            if (Build.VERSION.SDK_INT >= 28 && volume > 0 && volume < 1) r.setVolume((float) volume);
            return r;
        } catch (Throwable t) { return null; }
    }

    /** plays the chosen sound for a moment (used right after the person picks one) */
    public void preview(final boolean call) {
        main.post(new Runnable() { public void run() { playShort(call, 1, 3000); } });
    }

    private void playShort(boolean call, double volume, long maxMs) {
        try {
            if (playing != null) { try { playing.stop(); } catch (Throwable ignored) { } }
            if (stopPlaying != null) main.removeCallbacks(stopPlaying);
            final Ringtone r = makeTone(call, volume);
            playing = r;
            if (r == null) return;
            r.play();
            stopPlaying = new Runnable() { public void run() { try { r.stop(); } catch (Throwable ignored) { } } };
            main.postDelayed(stopPlaying, maxMs);
        } catch (Throwable ignored) { }
    }

    /** The app is open and a message arrived: play the chosen notification sound (the page asks for this when it is not "Velo"). */
    @JavascriptInterface
    public void playTone(String kind, double volume) {
        final double v = volume;
        main.post(new Runnable() { public void run() { playShort(false, v, 2500); } });
    }

    /** The app is open and a call is coming in: ring with the chosen ringtone until stopRing(). */
    @JavascriptInterface
    public boolean startRing() {
        main.post(new Runnable() {
            public void run() {
                try {
                    stopRingNow();
                    final Ringtone r = makeTone(true, 1);
                    ringing = r;
                    if (r == null) return;
                    if (Build.VERSION.SDK_INT >= 28) r.setLooping(true);
                    r.play();
                    main.postDelayed(new Runnable() { public void run() { if (ringing == r) stopRingNow(); } }, 60000);   // a call never rings longer than a minute
                    if (Build.VERSION.SDK_INT < 28) {          // older phones: start it again every few seconds
                        relooper = new Runnable() {
                            public void run() {
                                try { if (ringing == r) { if (!r.isPlaying()) r.play(); main.postDelayed(this, 1500); } } catch (Throwable ignored) { }
                            }
                        };
                        main.postDelayed(relooper, 1500);
                    }
                } catch (Throwable ignored) { }
            }
        });
        return true;
    }

    @JavascriptInterface
    public void stopRing() { main.post(new Runnable() { public void run() { stopRingNow(); } }); }

    private void stopRingNow() {
        try {
            if (relooper != null) { main.removeCallbacks(relooper); relooper = null; }
            Ringtone r = ringing; ringing = null;
            if (r != null) r.stop();
        } catch (Throwable ignored) { }
    }

    // ------------------------------------------------------------------ battery: messages and calls arrive at once only if Android does not put the app to sleep
    @JavascriptInterface
    public boolean batteryUnrestricted() {
        try {
            if (Build.VERSION.SDK_INT < 23) return true;
            PowerManager pm = (PowerManager) act.getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isIgnoringBatteryOptimizations(act.getPackageName());
        } catch (Throwable t) { return true; }
    }

    /** Opens Android's "allow Velo to run without battery limits" question (or the battery settings list). */
    @JavascriptInterface
    public void openBatterySettings() {
        act.runOnUiThread(new Runnable() {
            public void run() {
                try {
                    Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + act.getPackageName()));
                    act.startActivity(i);
                    return;
                } catch (Throwable ignored) { }
                try {
                    act.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                    return;
                } catch (Throwable ignored) { }
                try {
                    act.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + act.getPackageName())));
                } catch (Throwable ignored) { }
            }
        });
    }

    /** Asks once, with a short explanation, so pushes are not held back by battery saving. */
    @JavascriptInterface
    public void askBatteryOnce() {
        act.runOnUiThread(new Runnable() {
            public void run() {
                try {
                    if (batteryUnrestricted()) return;
                    final SharedPreferences sp = act.getSharedPreferences("velo", Context.MODE_PRIVATE);
                    if (sp.getBoolean("askedBattery", false)) return;
                    sp.edit().putBoolean("askedBattery", true).apply();
                    new AlertDialog.Builder(act)
                            .setTitle("Get messages and calls instantly")
                            .setMessage("Android can delay notifications to save battery. Allow Velo to run without battery limits so messages and calls arrive the second they are sent.")
                            .setNegativeButton("Not now", null)
                            .setPositiveButton("Allow", new DialogInterface.OnClickListener() {
                                public void onClick(DialogInterface d, int w) { openBatterySettings(); }
                            }).show();
                } catch (Throwable ignored) { }
            }
        });
    }

    // ---------------- app icon (the four launcher aliases are added at build time by shared/app-icons.mjs) ----------------

    private ComponentName iconAlias(int n) {
        return new ComponentName(act.getPackageName(), act.getPackageName() + ".VeloIconAlias" + n);
    }

    /** 1..4: the icon that is on the phone now (1 = the first one) */
    @JavascriptInterface
    public int getAppIcon() {
        try {
            PackageManager pm = act.getPackageManager();
            for (int i = 1; i <= 4; i++) {
                int st = pm.getComponentEnabledSetting(iconAlias(i));
                if (st == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                        || (st == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && i == 1)) return i;
            }
        } catch (Throwable ignored) { }
        return 1;
    }

    /** switches the launcher icon; the new one is switched on first so one is always there */
    @JavascriptInterface
    public boolean setAppIcon(int n) {
        if (n < 1 || n > 4) return false;
        try {
            PackageManager pm = act.getPackageManager();
            pm.setComponentEnabledSetting(iconAlias(n), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            for (int i = 1; i <= 4; i++) {
                if (i != n) pm.setComponentEnabledSetting(iconAlias(i), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
            }
            try {   // keep the long-press menu of the launcher icon in step (best effort)
                Class.forName(act.getPackageName() + ".VeloIcons").getMethod("publishShortcuts", Context.class).invoke(null, act);
            } catch (Throwable ignored) { }
            return true;
        } catch (Throwable e) {
            return false;
        }
    }

    // ---------------- device backup (VeloBackup writes the files, VeloBackupService shows the notification) ----------------

    /** "ok" when the folder can be made at the top of the phone storage, else "need-all-files" / "need-permission". */
    @JavascriptInterface
    public String storageState() { return VeloBackup.state(act); }

    /** Opens the "All files access" page for this app (older phones: the storage permission pop-up). */
    @JavascriptInterface
    public void requestStorage() {
        act.runOnUiThread(new Runnable() { public void run() { VeloBackup.requestAccess(act); } });
    }

    /** Makes BackUPs/Chats. JSON: {"ok":true,"path":...,"where":"storage"|"documents"} or {"ok":false,"error":...}. */
    @JavascriptInterface
    public String backupBegin(boolean allowDocuments) { return VeloBackup.begin(act, allowDocuments); }

    /** Starts the background service and its progress notification. */
    @JavascriptInterface
    public void backupServiceStart(final String title) {
        act.runOnUiThread(new Runnable() {
            public void run() { VeloBackup.askNotifications(act); VeloBackupService.begin(act, title); }
        });
    }

    @JavascriptInterface
    public String backupWrite(String rel, String text, boolean append) { return VeloBackup.writeText(rel, text, append); }

    @JavascriptInterface
    public String backupWriteB64(String rel, String b64, boolean append) { return VeloBackup.writeBase64(rel, b64, append); }

    @JavascriptInterface
    public void backupProgress(int pct, String detail) { VeloBackupService.progress(act, pct, detail); }

    @JavascriptInterface
    public void backupEnd(boolean ok, String detail) { VeloBackupService.end(act, ok, detail); }

    /** true once the person tapped Cancel in the notification */
    @JavascriptInterface
    public boolean backupCancelled() { return VeloBackupService.cancelled; }

    // ---------------- file updates from GitHub Releases (VeloUpdater / VeloRelease) ----------------

    /** JSON: {app, apk, version, last, result, state, applyAt, applyVer, heldVer, heldAt, canNow, nowVer, releases[]} */
    @JavascriptInterface
    public String updateStatus() { return VeloUpdater.statusJson(act); }

    /** "Refresh" in App Updates: looks at the releases right away (any network) */
    @JavascriptInterface
    public boolean updateCheckNow() { return VeloUpdater.checkAsync(act, true); }

    /** "Update now": switches to the files that are waiting (also those scheduled for later). Returns "" or a message for the person. */
    @JavascriptInterface
    public String updateApplyNow() { return VeloUpdater.applyNow(act); }

    /** the page started fine with the new files: they are trusted now */
    @JavascriptInterface
    public void updateBooted() { VeloUpdater.booted(act); }

    /** the version of the screens that are shown now, e.g. "4.0.1" */
    @JavascriptInterface
    public String getWebVersion() { return VeloUpdater.webVersion(act); }

    /** the version that was just switched to (given once), or "" */
    @JavascriptInterface
    public String takeJustUpdated() { return VeloUpdater.takeJustUpdated(act); }

    /** true once when the "New update of Velo available" notification opened the app: the page then shows App Updates */
    @JavascriptInterface
    public boolean takeOpenUpdates() { boolean v = VeloUpdater.openUpdatesPending; VeloUpdater.openUpdatesPending = false; return v; }
}
