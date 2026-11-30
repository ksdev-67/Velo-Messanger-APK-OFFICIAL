package ks.dev.velomsg.app;

import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.webkit.JavascriptInterface;

/** window.VeloAndroid inside the web page (see shared/native-bridge.js). */
public class VeloBridge {
    private final MainActivity act;

    public VeloBridge(MainActivity act) { this.act = act; }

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
}
