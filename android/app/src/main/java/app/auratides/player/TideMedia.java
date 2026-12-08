package app.auratides.player;

import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;

/**
 * AURA-TIDES · the bridge between the page and {@link TideMediaService}.
 *
 *   start({ title, artist, album, artwork, playing, position, duration })   → { running }
 *   update({ … any of the same fields … })                                  → { running }
 *   stop()                                                                  → { running }
 *   requestNotifications()                                                  → { granted }
 *
 * Event: `action` { action: 'play' | 'pause' | 'next' | 'previous' | 'seek' | 'stop', position? }.
 *
 * `position` and `duration` are seconds on the JavaScript side.
 */
@CapacitorPlugin(name = "TideMedia")
public class TideMedia extends Plugin {

    private static final String TAG = "TideMedia";

    private final Handler main = new Handler(Looper.getMainLooper());
    private TideMediaService.Listener listener;

    @Override
    public void load() {
        listener = (name, data) -> main.post(() -> {
            try {
                notifyListeners(name, JSObject.fromJSONObject(data));
            } catch (JSONException ignored) {
                /* an event the page cannot read is dropped */
            }
        });
        TideMediaService.addListener(listener);
    }

    @Override
    protected void handleOnDestroy() {
        TideMediaService.removeListener(listener);
        listener = null;
    }

    @PluginMethod
    public void start(PluginCall call) {
        send(call, TideMediaService.ACTION_START);
    }

    @PluginMethod
    public void update(PluginCall call) {
        send(call, TideMediaService.ACTION_UPDATE);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        send(call, TideMediaService.ACTION_STOP);
    }

    @PluginMethod
    public void requestNotifications(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted", TidePermissions.ensureNotifications(getContext(), getActivity()));
        call.resolve(result);
    }

    private void send(PluginCall call, String action) {
        Context context = getContext();
        if (context == null) {
            call.reject("the service is not available");
            return;
        }
        Intent intent = new Intent(context, TideMediaService.class).setAction(action);
        text(call, intent, TideMediaService.EXTRA_TITLE);
        text(call, intent, TideMediaService.EXTRA_ARTIST);
        text(call, intent, TideMediaService.EXTRA_ALBUM);
        text(call, intent, TideMediaService.EXTRA_ARTWORK);
        Boolean playing = call.getBoolean(TideMediaService.EXTRA_PLAYING);
        if (playing != null) intent.putExtra(TideMediaService.EXTRA_PLAYING, playing.booleanValue());
        Double position = call.getDouble(TideMediaService.EXTRA_POSITION);
        if (position != null) intent.putExtra(TideMediaService.EXTRA_POSITION, Math.round(position * 1000));
        Double duration = call.getDouble(TideMediaService.EXTRA_DURATION);
        if (duration != null) intent.putExtra(TideMediaService.EXTRA_DURATION, Math.round(duration * 1000));
        try {
            // A service that is not running is started in the foreground; when it is, a plain
            // start updates it.  Android refuses both from the background: the page carries on.
            if (TideMediaService.running) context.startService(intent);
            else ContextCompat.startForegroundService(context, intent);
        } catch (Exception ex) {
            Log.w(TAG, "the playback service could not be reached", ex);
        }
        JSObject result = new JSObject();
        result.put("running", TideMediaService.running);
        call.resolve(result);
    }

    private static void text(PluginCall call, Intent intent, String key) {
        String value = call.getString(key);
        if (value != null) intent.putExtra(key, value);
    }
}
