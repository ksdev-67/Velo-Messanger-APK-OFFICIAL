package ks.dev.velomsg.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** The 12-hourly look at the Velo-Updates releases (runs in the background; the APK is only downloaded on Wi-Fi). */
public class VeloUpdateWorker extends Worker {
    public VeloUpdateWorker(@NonNull Context context, @NonNull WorkerParameters params) { super(context, params); }

    @NonNull
    @Override
    public Result doWork() {
        try { VeloUpdater.check(getApplicationContext(), false); } catch (Throwable ignored) { /* try again in 12 hours */ }
        return Result.success();
    }
}
