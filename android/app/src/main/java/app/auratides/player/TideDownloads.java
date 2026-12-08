package app.auratides.player;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.List;

/**
 * AURA-TIDES · the bridge between the page and {@link TideDownloadService}.
 *
 *   enqueue({ id, urls, title, artist, mime, bytes, wifiOnly, track, tier })  → { id, queued }
 *   cancel({ id }) / forget({ id })                                            → { removed }
 *   list()                                                                     → { jobs: [...] }
 *   readChunk({ path, offset, length })                                        → { data, offset, length, total, eof }
 *   removeFile({ path })                                                       → { removed }
 *   requestNotifications()                                                     → { granted }
 *
 * Events: `progress` { id, received, total, fraction, state }, `done` { id, path, bytes, mime, track },
 * `failed` { id, message }.
 */
@CapacitorPlugin(name = "TideDownloads")
public class TideDownloads extends Plugin {

    private static final int CHUNK = 1024 * 1024;

    private final Handler main = new Handler(Looper.getMainLooper());
    private TideDownloadService.Listener listener;

    @Override
    public void load() {
        listener = (name, data) -> main.post(() -> {
            try {
                notifyListeners(name, JSObject.fromJSONObject(data));
            } catch (JSONException ignored) {
                /* an event the page cannot read is dropped */
            }
        });
        TideDownloadService.addListener(listener);
    }

    @Override
    protected void handleOnDestroy() {
        TideDownloadService.removeListener(listener);
        listener = null;
    }

    @PluginMethod
    public void enqueue(PluginCall call) {
        Context context = getContext();
        String id = call.getString("id", "");
        List<String> urls = new ArrayList<>();
        JSArray list = call.getArray("urls");
        if (list != null) {
            for (int i = 0; i < list.length(); i++) {
                String url = list.optString(i, "");
                if (TideDownloadService.isHttp(url) && !urls.contains(url)) urls.add(url);
            }
        }
        String first = call.getString("url", "");
        if (TideDownloadService.isHttp(first) && !urls.contains(first)) urls.add(0, first);
        if (context == null || id == null || id.isEmpty() || urls.isEmpty()) {
            call.reject("a download needs an id and an http(s) address");
            return;
        }

        TideDownloadService.Job job = new TideDownloadService.Job();
        job.id = id;
        job.urls = urls;
        job.title = call.getString("title", "Track");
        job.artist = call.getString("artist", "");
        job.mime = call.getString("mime", "audio/mpeg");
        Long bytes = call.getLong("bytes");
        job.bytes = bytes == null ? 0L : bytes;
        Boolean wifiOnly = call.getBoolean("wifiOnly");
        job.wifiOnly = wifiOnly != null && wifiOnly;
        JSONObject track = call.getObject("track");
        job.track = track == null ? "" : track.toString();
        job.tier = call.getString("tier", "lossy");
        job.state = "queued";
        job.createdAt = System.currentTimeMillis();

        TideDownloadService.enqueue(context, job);
        JSObject result = new JSObject();
        result.put("id", id);
        result.put("queued", true);
        call.resolve(result);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        Context context = getContext();
        String id = call.getString("id", "");
        JSObject result = new JSObject();
        result.put("removed", context != null && !id.isEmpty() && TideDownloadService.remove(context, id));
        call.resolve(result);
    }

    /** The page imported a finished file: the job and its bytes are no longer needed. */
    @PluginMethod
    public void forget(PluginCall call) {
        cancel(call);
    }

    @PluginMethod
    public void list(PluginCall call) {
        Context context = getContext();
        JSONArray jobs = context == null ? new JSONArray() : TideDownloadService.listJobs(context);
        JSObject result = new JSObject();
        result.put("jobs", jobs);
        call.resolve(result);
    }

    @PluginMethod
    public void readChunk(PluginCall call) {
        Context context = getContext();
        String path = call.getString("path", "");
        Long offsetValue = call.getLong("offset");
        long offset = offsetValue == null ? 0L : Math.max(0L, offsetValue);
        Integer lengthValue = call.getInt("length");
        int length = lengthValue == null || lengthValue <= 0 ? CHUNK : Math.min(lengthValue, 4 * CHUNK);
        if (context == null || path.isEmpty()) {
            call.reject("a path is required");
            return;
        }
        try {
            File file = new File(path).getCanonicalFile();
            File root = context.getFilesDir().getCanonicalFile();
            // Only files the app itself downloaded may be read.
            if (!file.getPath().startsWith(root.getPath() + File.separator)) {
                call.reject("that file is outside the app's storage");
                return;
            }
            JSObject result = new JSObject();
            try (RandomAccessFile in = new RandomAccessFile(file, "r")) {
                long total = in.length();
                int want = (int) Math.max(0, Math.min(length, total - offset));
                byte[] buffer = new byte[want];
                if (want > 0) {
                    in.seek(offset);
                    in.readFully(buffer);
                }
                result.put("data", Base64.encodeToString(buffer, Base64.NO_WRAP));
                result.put("offset", offset);
                result.put("length", want);
                result.put("total", total);
                result.put("eof", offset + want >= total);
            }
            call.resolve(result);
        } catch (IOException | SecurityException ex) {
            call.reject("the downloaded file could not be read: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void removeFile(PluginCall call) {
        Context context = getContext();
        String path = call.getString("path", "");
        JSObject result = new JSObject();
        result.put("removed", context != null && TideDownloadService.removeFile(context, path));
        call.resolve(result);
    }

    @PluginMethod
    public void requestNotifications(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted", TidePermissions.ensureNotifications(getContext(), getActivity()));
        call.resolve(result);
    }
}
