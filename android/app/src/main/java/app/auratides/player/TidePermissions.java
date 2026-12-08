package app.auratides.player;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

/** AURA-TIDES · the one runtime permission the app asks for: notifications (Android 13+). */
final class TidePermissions {

    static final int NOTIFICATION_REQUEST = 4103;

    private TidePermissions() {}

    /** True when a notification may be posted right now.  Asks for it when it was never granted. */
    static boolean ensureNotifications(Context context, Activity activity) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        if (context == null) return false;
        boolean granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        if (!granted && activity != null && !activity.isFinishing()) {
            final String[] permission = { Manifest.permission.POST_NOTIFICATIONS };
            activity.runOnUiThread(() -> {
                try {
                    ActivityCompat.requestPermissions(activity, permission, NOTIFICATION_REQUEST);
                } catch (Exception ignored) {
                    /* the dialog could not be shown: playback and downloads carry on */
                }
            });
        }
        return granted;
    }
}
