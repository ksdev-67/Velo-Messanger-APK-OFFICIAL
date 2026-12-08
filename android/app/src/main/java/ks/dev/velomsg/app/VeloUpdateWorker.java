package ks.dev.velomsg.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** The 12-hourly look for a newer version of the app's screens (runs on Wi-Fi, in the background). */
public class VeloUpdateWorker extends Worker {
    public VeloUpdateWorker(@NonNull Context context, @NonNull WorkerParameters params) { super(context, params); }

    @NonNull
    @Override
    public Result doWork() {
        try { VeloOta.check(VeloUpdater.of(getApplicationContext()), false); } catch (Throwable ignored) { /* try again in 12 hours */ }
        return Result.success();
    }
}
