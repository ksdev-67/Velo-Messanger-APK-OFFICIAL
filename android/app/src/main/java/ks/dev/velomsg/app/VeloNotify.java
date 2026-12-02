package ks.dev.velomsg.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;
import java.util.List;

/**
 * Notification helpers shared by the OneSignal extension (runs even when the app is closed),
 * MainActivity and the web page bridge.
 *
 *  - Notification channels (HIGH importance, so chat messages pop down as a banner with the sender's text
 *    and calls ring).  The sound is the PHONE'S OWN default notification sound / ringtone unless the person
 *    picked something else in Settings > Notifications (Velo's tones or any sound on the phone).
 *    A channel's sound can never be changed after it exists, so every choice has its own channel id and
 *    the one in use is picked when a notification is shown.
 *  - A real "incoming call" notification: ringtone that keeps ringing, Answer / Decline buttons and a
 *    full-screen call screen over the lock screen.
 */
public final class VeloNotify {
    private VeloNotify() { }

    /** The Velo 2.0.1 channels. The server still names them in every push, so they are kept (and re-created if missing):
     *  if the channel for the chosen sound can not be used for any reason, the notification is shown on these instead. */
    public static final String CH_MESSAGES_V3 = "velo_messages_v3";
    public static final String CH_CALLS_V3 = "velo_calls_v3";
    public static final String KEY_MSG_SOUND = "msgSound";
    public static final String KEY_CALL_SOUND = "callSound";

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

    // ---- sound choice: "default" (the phone's own) | "velo" (bundled tone) | "uri:<uri>|<title>" (picked on the phone)
    public static String soundChoice(Context ctx, boolean call) {
        try {
            String v = ctx.getSharedPreferences("velo", Context.MODE_PRIVATE).getString(call ? KEY_CALL_SOUND : KEY_MSG_SOUND, "default");
            return (v == null || v.isEmpty()) ? "default" : v;
        } catch (Throwable t) { return "default"; }
    }

    public static void setSoundChoice(Context ctx, boolean call, String choice) {
        ctx.getSharedPreferences("velo", Context.MODE_PRIVATE).edit().putString(call ? KEY_CALL_SOUND : KEY_MSG_SOUND, choice).apply();
    }

    private static String uriPart(String choice) {
        String s = choice.substring(4);
        int bar = s.indexOf('|');
        return bar >= 0 ? s.substring(0, bar) : s;
    }

    /** "default", "velo" or "custom" */
    public static String soundMode(Context ctx, boolean call) {
        String c = soundChoice(ctx, call);
        if ("velo".equals(c)) return "velo";
        if (c.startsWith("uri:")) return "custom";
        return "default";
    }

    public static String soundLabel(Context ctx, boolean call) {
        String c = soundChoice(ctx, call);
        if ("velo".equals(c)) return "Velo";
        if (c.startsWith("uri:")) {
            int bar = c.indexOf('|');
            String title = bar >= 0 ? c.substring(bar + 1).trim() : "";
            return title.isEmpty() ? "Chosen sound" : title;
        }
        return "Phone default";
    }

    public static Uri defaultUri(boolean call) {
        return call ? Settings.System.DEFAULT_RINGTONE_URI : Settings.System.DEFAULT_NOTIFICATION_URI;
    }

    /** the sound that goes with the current choice (never null: falls back to the phone's default) */
    public static Uri soundUri(Context ctx, boolean call) {
        String c = soundChoice(ctx, call);
        try {
            if ("velo".equals(c)) {
                Uri u = rawUri(ctx, call ? "velo_ringtone" : "velo_receive");
                if (u != null) return u;
            } else if (c.startsWith("uri:")) {
                Uri u = Uri.parse(uriPart(c));
                if (u != null) return u;
            }
        } catch (Throwable ignored) { }
        return defaultUri(call);
    }

    private static String channelIdFor(boolean call, String choice) {
        String p = call ? "velo_call_" : "velo_msg_";
        if ("velo".equals(choice)) return p + "velo";
        if (choice.startsWith("uri:")) return p + "c" + Integer.toHexString(uriPart(choice).hashCode());
        return p + "default";
    }

    @android.annotation.TargetApi(26)
    private static String ensureChannel(Context ctx, NotificationManager nm, boolean call) {
        String choice = soundChoice(ctx, call);
        String id = channelIdFor(call, choice);
        if (nm.getNotificationChannel(id) != null) return id;
        NotificationChannel c = new NotificationChannel(id, call ? "Calls" : "Messages", NotificationManager.IMPORTANCE_HIGH);
        c.setDescription(call ? "Incoming voice and video calls" : "New chat messages");
        c.enableVibration(true);
        c.setVibrationPattern(call ? new long[] { 0, 700, 500, 700, 500, 700, 500, 700, 500 } : new long[] { 0, 160, 80, 160 });
        c.enableLights(true);
        c.setLightColor(call ? 0xFF1FB866 : 0xFF2F7BFF);
        c.setShowBadge(!call);
        c.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        c.setSound(soundUri(ctx, call), new AudioAttributes.Builder()
                .setUsage(call ? AudioAttributes.USAGE_NOTIFICATION_RINGTONE : AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        nm.createNotificationChannel(c);
        return id;
    }

    /** the 2.0.1 channels with Velo's own tones: always present, so a push never lands on a channel that does not exist */
    @android.annotation.TargetApi(26)
    private static void ensureLegacyChannels(Context ctx, NotificationManager nm) {
        try {
            if (nm.getNotificationChannel(CH_MESSAGES_V3) == null) {
                NotificationChannel c = new NotificationChannel(CH_MESSAGES_V3, "Messages (Velo tone)", NotificationManager.IMPORTANCE_HIGH);
                c.setDescription("New chat messages");
                c.enableVibration(true);
                c.setVibrationPattern(new long[] { 0, 160, 80, 160 });
                c.enableLights(true);
                c.setLightColor(0xFF2F7BFF);
                c.setShowBadge(true);
                c.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                Uri snd = rawUri(ctx, "velo_receive");
                if (snd != null) c.setSound(snd, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
                nm.createNotificationChannel(c);
            }
        } catch (Throwable ignored) { }
        try {
            if (nm.getNotificationChannel(CH_CALLS_V3) == null) {
                NotificationChannel c = new NotificationChannel(CH_CALLS_V3, "Calls (Velo tone)", NotificationManager.IMPORTANCE_HIGH);
                c.setDescription("Incoming voice and video calls");
                c.enableVibration(true);
                c.setVibrationPattern(new long[] { 0, 700, 500, 700, 500, 700, 500, 700, 500 });
                c.enableLights(true);
                c.setLightColor(0xFF1FB866);
                c.setShowBadge(false);
                c.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                Uri snd = rawUri(ctx, "velo_ringtone");
                if (snd != null) c.setSound(snd, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
                nm.createNotificationChannel(c);
            }
        } catch (Throwable ignored) { }
    }

    /** deletes Velo channels of the same kind that are not the one in use (they belong to sounds that are no longer chosen) */
    @android.annotation.TargetApi(26)
    private static void dropOtherChannels(NotificationManager nm, boolean call, String keepId) {
        try {
            String prefix = call ? "velo_call_" : "velo_msg_";
            List<NotificationChannel> all = nm.getNotificationChannels();
            if (all == null) return;
            for (NotificationChannel ch : all) {
                String id = ch.getId();
                if (id != null && id.startsWith(prefix) && !id.equals(keepId)) nm.deleteNotificationChannel(id);
            }
        } catch (Throwable ignored) { }
    }

    /** Creates the channels for the current sound choices. Returns nothing; use messageChannelId / callChannelId to show. */
    public static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            ensureLegacyChannels(ctx, nm);
            String m = ensureChannel(ctx, nm, false);
            String c = ensureChannel(ctx, nm, true);
            dropOtherChannels(nm, false, m);
            dropOtherChannels(nm, true, c);
        } catch (Throwable ignored) { }
    }

    /** channel id of the Messages channel for the sound that is chosen now (null below Android 8) */
    public static String messageChannelId(Context ctx) { return channelId(ctx, false); }

    /** channel id of the Calls channel for the sound that is chosen now (null below Android 8) */
    public static String callChannelId(Context ctx) { return channelId(ctx, true); }

    private static String channelId(Context ctx, boolean call) {
        if (Build.VERSION.SDK_INT < 26) return null;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return null;
            String id = null;
            try { id = ensureChannel(ctx, nm, call); } catch (Throwable ignored) { }
            if (id != null && nm.getNotificationChannel(id) != null) return id;
            ensureLegacyChannels(ctx, nm);
            return call ? CH_CALLS_V3 : CH_MESSAGES_V3;
        } catch (Throwable t) { return call ? CH_CALLS_V3 : CH_MESSAGES_V3; }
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
        String ch = callChannelId(ctx);
        if (ch == null) ch = "velo_call_default";                       // Android 7 and older ignore the channel id

        PendingIntent open = activityIntent(ctx, callId, who, kind, "open");
        PendingIntent answer = activityIntent(ctx, callId, who, kind, "answer");
        PendingIntent decline = activityIntent(ctx, callId, who, kind, "decline");

        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, ch)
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
            b = new NotificationCompat.Builder(ctx, ch)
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
        if (Build.VERSION.SDK_INT < 26) {                // Android 7 and older: the sound belongs to the notification itself
            try { n.sound = soundUri(ctx, true); n.audioStreamType = android.media.AudioManager.STREAM_RING; n.defaults |= Notification.DEFAULT_VIBRATE; } catch (Throwable ignored) { }
        }
        n.flags |= Notification.FLAG_INSISTENT;          // keep ringing until answered, declined or timed out
        try {
            nm.notify(notifId(callId), n);
        } catch (Throwable t) {
            return false;
        }
        if (!shownSoon(nm, notifId(callId))) return false;   // the system dropped it: let OneSignal show its own notification
        ringingCallId = callId;
        return true;
    }

    /** true when the notification with this id is on screen (waits up to about 0.7 s for the system to post it) */
    private static boolean shownSoon(NotificationManager nm, int id) {
        if (Build.VERSION.SDK_INT < 23) return true;
        try {
            for (int i = 0; i < 14; i++) {
                for (android.service.notification.StatusBarNotification s : nm.getActiveNotifications()) {
                    if (s.getId() == id) return true;
                }
                try { Thread.sleep(50); } catch (InterruptedException e) { return true; }
            }
            return false;
        } catch (Throwable t) { return true; }
    }

    // ---- "Notification check" (Settings > Notifications): what the phone does with Velo's pushes
    public static void note(Context ctx, String what) {
        try {
            String t = new java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(new java.util.Date());
            ctx.getSharedPreferences("velo", Context.MODE_PRIVATE).edit().putString("lastPush", t + " " + what).apply();
        } catch (Throwable ignored) { }
    }

    public static String lastNote(Context ctx) {
        try { return ctx.getSharedPreferences("velo", Context.MODE_PRIVATE).getString("lastPush", ""); } catch (Throwable t) { return ""; }
    }

    private static String importanceName(int i) {
        switch (i) {
            case 0: return "OFF";
            case 1: return "min";
            case 2: return "low (no banner)";
            case 3: return "default";
            case 4: return "high";
            default: return "max";
        }
    }

    public static String status(Context ctx) {
        StringBuilder sb = new StringBuilder();
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            boolean on = nm == null || nm.areNotificationsEnabled();
            sb.append(on ? "Notifications: ON in phone settings" : "Notifications: OFF in phone settings (turn them on for Velo)");
            if (Build.VERSION.SDK_INT >= 26 && nm != null) {
                String m = messageChannelId(ctx), c = callChannelId(ctx);
                NotificationChannel mc = m == null ? null : nm.getNotificationChannel(m);
                NotificationChannel cc = c == null ? null : nm.getNotificationChannel(c);
                sb.append("\nMessages channel: ").append(mc == null ? "missing" : importanceName(mc.getImportance()));
                sb.append("\nCalls channel: ").append(cc == null ? "missing" : importanceName(cc.getImportance()));
            }
        } catch (Throwable t) { sb.append("(could not read the notification settings)"); }
        String last = lastNote(ctx);
        sb.append("\nLast push this phone got: ").append(last.isEmpty() ? "none yet" : last);
        return sb.toString();
    }

    /** posts a chat-style test notification through the same channel real messages use */
    public static String test(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return "The phone's notification service is not available.";
            if (!nm.areNotificationsEnabled()) return "Notifications are OFF for Velo in the phone's settings. Turn them on, then try again.";
            ensureChannels(ctx);
            String ch = messageChannelId(ctx);
            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, ch == null ? "velo_msg_default" : ch)
                    .setSmallIcon(R.drawable.ic_stat_velo)
                    .setColor(0xFF2F7BFF)
                    .setContentTitle("Velo test")
                    .setContentText("If you can see this, notifications work.")
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setAutoCancel(true);
            nm.notify(8999, b.build());
            note(ctx, "test notification");
            return "Test notification sent. Pull down the notification bar to see it.";
        } catch (Throwable t) { return "The phone refused the notification: " + t; }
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
