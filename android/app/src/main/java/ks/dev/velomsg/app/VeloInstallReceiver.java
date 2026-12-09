package ks.dev.velomsg.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** Android's installer reports here while it installs a downloaded Velo update. */
public class VeloInstallReceiver extends BroadcastReceiver {
    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context context, Intent intent) {
        try {
            if (intent == null) return;
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                // Android wants one tap on "Install" (some phones allow an update without it): show its screen now if Velo is open, otherwise a notification
                Intent confirm = (Intent) intent.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm == null) return;
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (VeloNotify.foreground) {
                    try { context.startActivity(confirm); return; } catch (Throwable ignored) { /* fall back to the notification */ }
                }
                VeloUpdater.notifyReady(context, confirm);
            } else if (status != PackageInstaller.STATUS_SUCCESS) {
                VeloUpdater.installFailed(context, status, message);
            }
        } catch (Throwable ignored) { /* never crash the app because of an update */ }
    }
}
