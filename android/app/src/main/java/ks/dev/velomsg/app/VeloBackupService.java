package ks.dev.velomsg.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * Keeps a backup alive when Velo is not on screen. While it runs the phone shows a notification with the
 * progress bar, the percentage and what is being backed up (with a Cancel button).
 */
public class VeloBackupService extends Service {
    static final String CHANNEL = "velo_backup";
    static final int ID_RUN = 8201, ID_DONE = 8202;
    static final String ACTION_CANCEL = "ks.dev.velomsg.app.BACKUP_CANCEL";

    static volatile boolean running = false;
    static volatile boolean cancelled = false;
    private static volatile String title = "Backing up your chats";
    private static volatile int lastPct = 0;
    private static volatile String lastDetail = "";
    private static long lastNotify = 0;
    private PowerManager.WakeLock wake;

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Backups", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Progress while your chats are backed up");
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    /** starts the foreground service (call while the app is open) */
    static void begin(Context c, String t) {
        cancelled = false; lastPct = 0; lastDetail = "Getting ready…"; lastNotify = 0;
        if (t != null && !t.isEmpty()) title = t;
        ensureChannel(c);
        try { ((NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(ID_DONE); } catch (Throwable ignored) { }
        try { ContextCompat.startForegroundService(c, new Intent(c, VeloBackupService.class)); running = true; }
        catch (Throwable e) { running = false; post(c, true); }   // could not start a service: still show the notification
    }

    /** updates the notification (at most a few times a second) */
    static void progress(Context c, int pct, String detail) {
        lastPct = Math.max(0, Math.min(100, pct));
        if (detail != null) lastDetail = detail;
        long now = System.currentTimeMillis();
        if (now - lastNotify < 350 && lastPct < 100) return;
        lastNotify = now;
        post(c, false);
    }

    /** stops the service and leaves a normal notification saying how it went */
    static void end(Context c, boolean ok, String detail) {
        running = false;
        try { c.stopService(new Intent(c, VeloBackupService.class)); } catch (Throwable ignored) { }
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        try { nm.cancel(ID_RUN); } catch (Throwable ignored) { }
        try {
            ensureChannel(c);
            Notification n = new NotificationCompat.Builder(c, CHANNEL)
                    .setSmallIcon(R.drawable.ic_stat_velo)
                    .setContentTitle(ok ? "Backup complete" : (cancelled ? "Backup cancelled" : "Backup did not finish"))
                    .setContentText(detail == null ? "" : detail)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(detail == null ? "" : detail))
                    .setContentIntent(openApp(c))
                    .setAutoCancel(true)
                    .setPriority(NotificationCompat.PRIORITY_LOW)
                    .build();
            nm.notify(ID_DONE, n);
        } catch (Throwable ignored) { }
    }

    private static PendingIntent openApp(Context c) {
        Intent i = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (i == null) i = new Intent();
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static Notification build(Context c) {
        Intent cancel = new Intent(c, VeloBackupService.class).setAction(ACTION_CANCEL);
        PendingIntent cancelPi = PendingIntent.getService(c, 1, cancel, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_velo)
                .setContentTitle(title + " · " + lastPct + "%")
                .setContentText(lastDetail)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(lastDetail))
                .setProgress(100, lastPct, lastPct <= 0)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(openApp(c))
                .addAction(0, cancelled ? "Cancelling…" : "Cancel", cancelPi);
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }

    private static void post(Context c, boolean force) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            nm.notify(ID_RUN, build(c));
        } catch (Throwable ignored) { }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_CANCEL.equals(intent.getAction())) {
            cancelled = true;
            post(this, true);
            return START_NOT_STICKY;
        }
        try {
            ensureChannel(this);
            Notification n = build(this);
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID_RUN, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(ID_RUN, n);
            if (wake == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "velo:backup");
                wake.acquire(60L * 60L * 1000L);
            }
        } catch (Throwable e) { stopSelf(); }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        try { if (wake != null && wake.isHeld()) wake.release(); } catch (Throwable ignored) { }
        wake = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
