package app.auratides.player;

import android.content.Context;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * AURA-TIDES · haptics.  The web layer calls `impact({ style })` with one of the styles below
 * and falls back to `navigator.vibrate` when this plugin is not there (the web build).
 */
@CapacitorPlugin(name = "TideHaptics")
public class TideHaptics extends Plugin {

    // Milliseconds: on, off, on, … — the same patterns the web fallback uses.
    private static final long[] TAP = { 8 };
    private static final long[] SELECT = { 12 };
    private static final long[] PLAY = { 10, 30, 10 };
    private static final long[] SKIP = { 14, 24, 14 };
    private static final long[] LIKE = { 8, 40, 16 };
    private static final long[] ERROR = { 40, 40, 40 };

    @PluginMethod
    public void impact(PluginCall call) {
        String style = call.getString("style", "tap");
        boolean vibrated = vibrate(patternFor(style));
        JSObject result = new JSObject();
        result.put("vibrated", vibrated);
        call.resolve(result);
    }

    private static long[] patternFor(String style) {
        if (style == null) return TAP;
        if ("select".equals(style)) return SELECT;
        if ("play".equals(style)) return PLAY;
        if ("skip".equals(style)) return SKIP;
        if ("like".equals(style)) return LIKE;
        if ("error".equals(style)) return ERROR;
        return TAP;
    }

    private boolean vibrate(long[] pattern) {
        Context context = getContext();
        if (context == null) return false;
        Vibrator vibrator;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager manager = (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            vibrator = manager == null ? null : manager.getDefaultVibrator();
        } else {
            vibrator = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        }
        if (vibrator == null || !vibrator.hasVibrator()) return false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                long[] timings = new long[pattern.length];
                int[] amplitudes = new int[pattern.length];
                for (int i = 0; i < pattern.length; i++) {
                    timings[i] = pattern[i];
                    amplitudes[i] = (i % 2 == 0) ? VibrationEffect.DEFAULT_AMPLITUDE : 0;
                }
                vibrator.vibrate(VibrationEffect.createWaveform(timings, amplitudes, -1));
            } else {
                vibrator.vibrate(pattern, -1);
            }
            return true;
        } catch (Exception ex) {
            return false;
        }
    }
}
