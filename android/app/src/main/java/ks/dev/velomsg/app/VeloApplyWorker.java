package ks.dev.velomsg.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/**
 * Runs when the app is closed:
 *   kind "eval"   = the time of a scheduled update has come: look if something is due (shows the notification, starts the 14 seconds)
 *   kind "finish" = the 14 seconds are over: switch to the new files (they load the next time Velo opens)
 */
public class VeloApplyWorker extends Worker {
    public VeloApplyWorker(@NonNull Context context, @NonNull WorkerParameters params) { super(context, params); }

    @NonNull
    @Override
    public Result doWork() {
        try {
            String kind = getInputData().getString("kind");
            if ("finish".equals(kind)) VeloUpdater.finish(getApplicationContext());
            else VeloUpdater.evaluate(getApplicationContext());
        } catch (Throwable ignored) { /* the app looks again when it is opened */ }
        return Result.success();
    }
}
