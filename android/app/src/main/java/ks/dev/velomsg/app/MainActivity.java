package ks.dev.velomsg.app;

import android.app.Activity;
import android.content.Intent;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final int REQ_PICK_SOUND = 6701;
    private boolean pickingCallSound = false;
    private VeloBridge veloBridge;
    private static long lastRendererLoss = 0;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        VeloUpdater.cleanup(this);              // remove finished / leftover update files
        super.onCreate(savedInstanceState);
        VeloUpdater.schedule(this);             // look at the Velo-Updates releases every 12 hours
        VeloNotify.ensureChannels(this);
        try {
            WebView web = getBridge().getWebView();
            if (web != null) { veloBridge = new VeloBridge(this); web.addJavascriptInterface(veloBridge, "VeloAndroid"); }
        } catch (Exception ignored) { }
        // Android may stop the page's renderer process while the app is in the background (low memory) or if it
        // crashes. Left alone that closes the whole app ("Velo crashed"). Instead open the app again at once:
        // chats and messages come from the local cache, so it looks like a normal start.
        try {
            getBridge().addWebViewListener(new WebViewListener() {
                @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    final long now = System.currentTimeMillis();
                    final boolean again = now - lastRendererLoss < 8000;      // twice in a row: do not loop
                    lastRendererLoss = now;
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            try { if (again) finish(); else recreate(); } catch (Throwable ignored) { }
                        }
                    });
                    return true;
                }
            });
        } catch (Throwable ignored) { }
        handleCallIntent(getIntent());
        VeloIncoming.handle(this, getIntent());     // opened by a Velo link or from the Android share sheet
        handleUpdateIntent(getIntent());
    }

    @Override
    public void onStart() {
        super.onStart();
        // The app is designed in fixed sizes: ignore the phone's "font size" setting so the layout
        // (for example the one-line "Velo Messenger" title) looks the same on every phone.
        try {
            WebView web = getBridge().getWebView();
            if (web != null) {
                WebSettings settings = web.getSettings();
                settings.setTextZoom(100);
            }
        } catch (Exception ignored) { }
    }

    // "in use" heartbeat for the self-update: a downloaded update is only installed after 2 minutes of not using the app
    private final android.os.Handler useBeat = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable useTick = new Runnable() {
        @Override public void run() {
            try { VeloUpdater.markUsed(MainActivity.this); } catch (Throwable ignored) { /* never block the app */ }
            useBeat.postDelayed(this, 20000);
        }
    };

    @Override
    public void onResume() {
        super.onResume();
        VeloNotify.foreground = true;
        useBeat.removeCallbacks(useTick);
        useBeat.post(useTick);
        VeloUpdater.onEnter(this);
        VeloUpdater.maybeCheck(this);
        pokePage();
    }

    @Override
    public void onPause() {
        VeloNotify.foreground = false;
        useBeat.removeCallbacks(useTick);
        try { VeloUpdater.onLeave(this); } catch (Throwable ignored) { /* never block the app */ }
        super.onPause();
    }

    @Override
    public void onStop() {
        super.onStop();
        if (veloBridge != null) veloBridge.stopRing();      // the page can't stop a tone once the app is in the background
        showOverLockScreen(false);              // only a ringing / running call may sit on top of the lock screen
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleCallIntent(intent);
        VeloIncoming.handle(this, intent);
        handleUpdateIntent(intent);
        pokePage();
    }

    @Override
    public void onDestroy() {
        try {
            // a backup runs inside the page, so it cannot go on once the app is closed
            if (VeloBackupService.running) VeloBackupService.end(this, false, "Velo was closed before the backup finished. Open Velo and back up again.");
        } catch (Throwable ignored) { }
        super.onDestroy();
    }

    /** the "Velo update ready" notification opened the app: the page shows App Updates */
    private void handleUpdateIntent(Intent intent) {
        try {
            if (intent != null && intent.getBooleanExtra(VeloUpdater.EXTRA_OPEN, false)) {
                VeloUpdater.openUpdatesPending = true;
                intent.removeExtra(VeloUpdater.EXTRA_OPEN);
            }
        } catch (Throwable ignored) { }
    }

    /** A call notification (body, full-screen alert, Answer or Decline button) opened the app. */
    private void handleCallIntent(Intent intent) {
        try {
            if (intent == null) return;
            String id = intent.getStringExtra(VeloNotify.EXTRA_ID);
            if (id == null || id.isEmpty()) return;
            String action = intent.getStringExtra(VeloNotify.EXTRA_ACTION);
            if (action == null) action = "open";
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("name", intent.getStringExtra(VeloNotify.EXTRA_NAME));
            o.put("kind", intent.getStringExtra(VeloNotify.EXTRA_KIND));
            o.put("action", action);
            o.put("t", System.currentTimeMillis());
            VeloNotify.pendingCall = o.toString();
            intent.removeExtra(VeloNotify.EXTRA_ID);                     // handled once
            if ("answer".equals(action) || "decline".equals(action)) VeloNotify.cancelCall(this, id);   // stop the ringing at once
            if (!"decline".equals(action)) showOverLockScreen(true);
        } catch (Throwable ignored) { }
    }

    public void showOverLockScreen(boolean on) {
        try {
            if (Build.VERSION.SDK_INT >= 27) {
                setShowWhenLocked(on);
                setTurnScreenOn(on);
            } else {
                int f = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;
                if (on) getWindow().addFlags(f); else getWindow().clearFlags(f);
            }
        } catch (Throwable ignored) { }
    }

    /** asks the web page to look for a call that was just opened from a notification */
    private void pokePage() {
        try {
            final WebView web = getBridge().getWebView();
            if (web == null) return;
            web.post(new Runnable() {
                public void run() {
                    try { web.evaluateJavascript("window.veloCheckNativeCall&&window.veloCheckNativeCall();window.veloIncoming&&window.veloIncoming();window.veloCheckUpdateIntent&&window.veloCheckUpdateIntent()", null); } catch (Throwable ignored) { }
                }
            });
        } catch (Throwable ignored) { }
    }

    /** Settings > Notifications > "Choose from phone": opens Android's own sound picker. */
    public void pickSound(boolean call) {
        try {
            pickingCallSound = call;
            Intent i = new Intent(RingtoneManager.ACTION_RINGTONE_PICKER);
            i.putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, call ? RingtoneManager.TYPE_RINGTONE : RingtoneManager.TYPE_NOTIFICATION);
            i.putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, call ? "Call ringtone" : "Notification sound");
            i.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true);
            i.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false);
            i.putExtra(RingtoneManager.EXTRA_RINGTONE_DEFAULT_URI, VeloNotify.defaultUri(call));
            i.putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, VeloNotify.soundUri(this, call));
            startActivityForResult(i, REQ_PICK_SOUND);
        } catch (Throwable ignored) { }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PICK_SOUND || resultCode != Activity.RESULT_OK || data == null) return;
        try {
            boolean call = pickingCallSound;
            Uri uri = data.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI);
            if (uri == null) return;
            String choice;
            if (uri.equals(VeloNotify.defaultUri(call))) {
                choice = "default";
            } else {
                String title = "";
                try {
                    Ringtone r = RingtoneManager.getRingtone(this, uri);
                    if (r != null) title = r.getTitle(this);
                } catch (Throwable ignored) { }
                if (title == null) title = "";
                choice = "uri:" + uri.toString() + "|" + title.replace('|', ' ');
            }
            VeloNotify.setSoundChoice(this, call, choice);
            VeloNotify.ensureChannels(this);
            if (veloBridge != null) veloBridge.preview(call);
            soundChangedPage();
        } catch (Throwable ignored) { }
    }

    /** tells the Settings page that a sound choice changed, so it shows the new name */
    public void soundChangedPage() {
        try {
            final WebView web = getBridge().getWebView();
            if (web == null) return;
            web.post(new Runnable() {
                public void run() {
                    try { web.evaluateJavascript("window.veloSoundChanged&&window.veloSoundChanged()", null); } catch (Throwable ignored) { }
                }
            });
        } catch (Throwable ignored) { }
    }
}
