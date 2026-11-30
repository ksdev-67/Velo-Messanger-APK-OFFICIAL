package ks.dev.velomsg.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;

/**
 * Notification helpers shared by the OneSignal extension (runs even when the app is closed),
 * MainActivity and the web page bridge.
 *
 *  - Two notification channels with Velo's own sounds and HIGH importance, so chat messages pop down
 *    as a banner (heads-up) with the sender's text, and calls ring.
 *  - A real "incoming call" notification: ringtone that keeps ringing, Answer / Decline buttons and a
 *    full-screen call screen over the lock screen.
 */
public final class VeloNotify {
    private VeloNotify() { }

    public static final String CH_MESSAGES = "velo_messages_v3";
    public static final String CH_CALLS = "velo_calls_v3";

    public static final String EXTRA_ID = "velo_call_id";
    public static final String EXTRA_NAME = "velo_call_name";
    public static final String EXTRA_KIND = "velo_call_kind";
    public static final String EXTRA_ACTION = "velo_call_action";

    /** true while MainActivity is on screen (the web page then rings / plays sounds by itself) */
    public static volatile boolean foreground = false;
    /** the call whose notification is ringing right now ("" = none) */
    public static volatile String ringingCallId = "";
    /** JSON about a call that was opened from a notification, waiting for the web page to pick it up */
    public static volatile String pendingCall = "";

    private static Uri rawUri(Context ctx, String name) {
        int id = ctx.getResources().getIdentifier(name, "raw", ctx.getPackageName());
        if (id == 0) return null;
        return Uri.parse("android.resource://" + ctx.getPackageName() + "/" + id);
    }

    public static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            if (nm.getNotificationChannel(CH_MESSAGES) == null) {
                NotificationChannel c = new NotificationChannel(CH_MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH);
                c.setDescription("New chat messages");
                c.enableVibration(true);
                c.setVibrationPattern(new long[] { 0, 160, 80, 160 });
                c.enableLights(true);
                c.setLightColor(0xFF2F7BFF);
                c.setShowBadge(true);
                c.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                Uri snd = rawUri(ctx, "velo_receive");
                if (snd != null) {
                    c.setSound(snd, new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
                }
                nm.createNotificationChannel(c);
            }

            if (nm.getNotificationChannel(CH_CALLS) == null) {
                NotificationChannel c = new NotificationChannel(CH_CALLS, "Calls", NotificationManager.IMPORTANCE_HIGH);
                c.setDescription("Incoming voice and video calls");
                c.enableVibration(true);
                c.setVibrationPattern(new long[] { 0, 700, 500, 700, 500, 700, 500, 700, 500 });
                c.enableLights(true);
                c.setLightColor(0xFF1FB866);
                c.setShowBadge(false);
                c.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                Uri snd = rawUri(ctx, "velo_ringtone");
                if (snd != null) {
                    c.setSound(snd, new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
                }
                nm.createNotificationChannel(c);
            }
        } catch (Throwable ignored) { }
    }

    private static int notifId(String callId) {
        return 9000 + Math.abs((callId == null ? "" : callId).hashCode() % 90000);
    }

    private static PendingIntent activityIntent(Context ctx, String callId, String name, String kind, String action) {
        Intent i = new Intent(ctx, MainActivity.class);
        i.setAction("ks.velo.CALL." + action);
        i.putExtra(EXTRA_ID, callId);
        i.putExtra(EXTRA_NAME, name);
        i.putExtra(EXTRA_KIND, kind);
        i.putExtra(EXTRA_ACTION, action);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getActivity(ctx, (callId + action).hashCode(), i, flags);
    }

    /** Shows the ringing "incoming call" notification. Returns false if it could not be shown. */
    public static boolean showCall(Context ctx, String callId, String name, String kind) {
        if (callId == null || callId.isEmpty()) return false;
        String who = (name == null || name.trim().isEmpty()) ? "Someone" : name.trim();
        boolean video = "video".equals(kind);
        String text = video ? "Incoming video call" : "Incoming voice call";
        ensureChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return false;

        PendingIntent open = activityIntent(ctx, callId, who, kind, "open");
        PendingIntent answer = activityIntent(ctx, callId, who, kind, "answer");
        PendingIntent decline = activityIntent(ctx, callId, who, kind, "decline");

        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CH_CALLS)
                .setSmallIcon(R.drawable.ic_stat_velo)
                .setColor(0xFF2F7BFF)
                .setContentTitle(who)
                .setContentText(text)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(45000)
                .setContentIntent(open)
                .setFullScreenIntent(open, true);

        Notification n;
        try {
            Person caller = new Person.Builder().setName(who).setImportant(true).build();
            b.setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer));
            n = b.build();
        } catch (Throwable t) {                          // very old / unusual ROMs: plain notification with two buttons
            b = new NotificationCompat.Builder(ctx, CH_CALLS)
                    .setSmallIcon(R.drawable.ic_stat_velo)
                    .setColor(0xFF2F7BFF)
                    .setContentTitle(who)
                    .setContentText(text)
                    .setCategory(NotificationCompat.CATEGORY_CALL)
                    .setPriority(NotificationCompat.PRIORITY_MAX)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setOngoing(true)
                    .setTimeoutAfter(45000)
                    .setContentIntent(open)
                    .setFullScreenIntent(open, true)
                    .addAction(0, "Decline", decline)
                    .addAction(0, "Answer", answer);
            n = b.build();
        }
        n.flags |= Notification.FLAG_INSISTENT;          // keep ringing until answered, declined or timed out
        try {
            nm.notify(notifId(callId), n);
        } catch (Throwable t) {
            return false;
        }
        ringingCallId = callId;
        return true;
    }

    /** Stops the ringing notification of this call (or of the current one when callId is empty). */
    public static void cancelCall(Context ctx, String callId) {
        try {
            String id = (callId == null || callId.isEmpty()) ? ringingCallId : callId;
            if (id == null || id.isEmpty()) return;
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(notifId(id));
            if (id.equals(ringingCallId)) ringingCallId = "";
        } catch (Throwable ignored) { }
    }
}
