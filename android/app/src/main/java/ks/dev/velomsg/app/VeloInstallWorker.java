package ks.dev.velomsg.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** Runs 2 minutes after the app was left: installs a downloaded update if the app is still not in use. */
public class VeloInstallWorker extends Worker {
    public VeloInstallWorker(@NonNull Context context, @NonNull WorkerParameters params) { super(context, params); }

    @NonNull
    @Override
    public Result doWork() {
        try { VeloUpdater.installIfIdle(getApplicationContext()); } catch (Throwable ignored) { /* the person can still tap Install */ }
        return Result.success();
    }
}
