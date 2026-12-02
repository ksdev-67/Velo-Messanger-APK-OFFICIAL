package ks.dev.velomsg.app;

import android.content.Context;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import com.onesignal.notifications.IDisplayableMutableNotification;
import com.onesignal.notifications.INotificationReceivedEvent;
import com.onesignal.notifications.INotificationServiceExtension;
import org.json.JSONObject;

/**
 * Runs inside the app the moment a OneSignal push arrives - even if the app is closed.
 *  - makes sure the Velo notification channels exist (heads-up banner + Velo sounds)
 *  - call pushes become a real ringing incoming-call notification with a full-screen call screen
 *  - chat pushes are shown by OneSignal as usual (sender name + message text), on the Messages channel that
 *    matches the sound chosen in Settings (the phone's own notification sound unless the person picked another)
 * Registered in AndroidManifest.xml (meta-data com.onesignal.NotificationServiceExtension).
 */
public class VeloNotificationExtension implements INotificationServiceExtension {
    @Override
    public void onNotificationReceived(INotificationReceivedEvent event) {
        try {
            Context ctx = event.getContext();
            VeloNotify.ensureChannels(ctx);
            IDisplayableMutableNotification n = event.getNotification();
            JSONObject d = n.getAdditionalData();
            String type = d == null ? "" : d.optString("type", "");
            if (!"call".equals(type)) {
                if ("msg".equals(type)) {
                    VeloNotify.note(ctx, "message");
                    useMessageChannel(ctx, n);   // chat message: normal display, on the right channel
                }
                return;
            }

            String callId = d.optString("callId", "");
            long sent = n.getSentTime();
            if (sent > 0 && System.currentTimeMillis() - sent > 60000L) {   // a call push that arrived late: nobody is ringing any more
                event.preventDefault(true);
                return;
            }
            String title = n.getTitle() == null ? "" : n.getTitle();
            String body = n.getBody() == null ? "" : n.getBody();
            String name = d.optString("fromName", "");
            if (name.isEmpty() && body.endsWith(" is calling you")) name = body.substring(0, body.length() - " is calling you".length());
            String kind = d.optString("kind", title.toLowerCase().contains("video") ? "video" : "voice");

            VeloNotify.note(ctx, "call from " + name);
            if (VeloNotify.foreground) {                             // the app is on screen: the page rings by itself
                try {
                    JSONObject o = new JSONObject();
                    o.put("id", callId); o.put("name", name); o.put("kind", kind); o.put("action", "ring");
                    o.put("t", System.currentTimeMillis());
                    VeloNotify.pendingCall = o.toString();
                } catch (Throwable ignored) { }
                event.preventDefault(true);
                return;
            }
            if (VeloNotify.showCall(ctx, callId, name, kind)) event.preventDefault(true);   // we drew it ourselves
            else VeloNotify.note(ctx, "call (shown by OneSignal)");                          // otherwise OneSignal shows its normal notification
        } catch (Throwable ignored) {
            // any problem: OneSignal shows the normal notification
        }
    }

    /** Shows the chat push on the channel that carries the chosen notification sound (the server names an older channel). */
    private static void useMessageChannel(Context ctx, IDisplayableMutableNotification n) {
        try {
            final String ch = VeloNotify.messageChannelId(ctx);
            final Uri legacySound = Build.VERSION.SDK_INT < 26 ? VeloNotify.soundUri(ctx, false) : null;
            n.setExtender(new NotificationCompat.Extender() {
                @Override
                public NotificationCompat.Builder extend(NotificationCompat.Builder b) {
                    try {
                        if (ch != null) b.setChannelId(ch);
                        else if (legacySound != null) b.setSound(legacySound);
                    } catch (Throwable ignored) { }
                    return b;
                }
            });
        } catch (Throwable ignored) { }
    }
}
