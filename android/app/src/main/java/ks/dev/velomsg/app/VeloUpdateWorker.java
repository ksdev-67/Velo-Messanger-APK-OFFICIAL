package ks.dev.velomsg.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** The 3-hourly look at the Velo-Updates releases (runs in the background, also when the app is closed): saves new files quietly. */
public class VeloUpdateWorker extends Worker {
    public VeloUpdateWorker(@NonNull Context context, @NonNull WorkerParameters params) { super(context, params); }

    @NonNull
    @Override
    public Result doWork() {
        try { VeloUpdater.check(getApplicationContext(), true); } catch (Throwable ignored) { /* try again in 3 hours */ }
        return Result.success();
    }
}
