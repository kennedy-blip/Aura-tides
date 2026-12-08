package app.auratides.player;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * AURA-TIDES · background downloads.
 *
 * A foreground service that keeps downloading while the app is closed, with a progress
 * notification for the queue and a notification when a track is finished.  Every job is written
 * to SharedPreferences, so a download survives the process being killed and is resumed (byte
 * ranges, from where it stopped) the next time the service starts.
 *
 * Each address is read in ranges: the API relay caps every answer at 2 MiB, and a host that
 * drops the connection is picked up again from the last byte written.  A job carries several
 * addresses (the file itself, its alternates, the relay); the next one is tried when one fails.
 *
 * The web layer (src/lib/stores/downloads.js) enqueues jobs, listens for `progress`, `done` and
 * `failed`, then reads the finished file in chunks (TideDownloads.readChunk) and stores it in
 * IndexedDB for offline playback.
 */
public class TideDownloadService extends Service {

    private static final String TAG = "TideDownloads";
    private static final String PREFS = "tide_downloads";
    private static final String KEY_JOBS = "jobs";
    private static final String CHANNEL_ID = "tide_downloads";
    private static final int NOTIFICATION_ID = 4101;
    private static final int DONE_NOTIFICATION_ID = 4200;
    private static final int MAX_RANGES = 8192;
    private static final int REDIRECTS = 6;
    private static final long RECHECK_MS = 30000L;

    static final String ACTION_ENQUEUE = "app.auratides.player.action.DOWNLOAD_ENQUEUE";
    static final String ACTION_CANCEL = "app.auratides.player.action.DOWNLOAD_CANCEL";
    static final String EXTRA_ID = "id";

    private static final Object LOCK = new Object();
    private static final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private static final List<String> cancelled = new ArrayList<>();
    private static List<Job> memory = null; // the saved list, read once per process

    /** A job, as the web layer describes it. */
    static class Job {
        String id = "";
        List<String> urls = new ArrayList<>();
        String title = "";
        String artist = "";
        String mime = "audio/mpeg";
        long bytes = 0;
        boolean wifiOnly = false;
        String track = ""; // the track as JSON: the page can import the file after a restart
        String tier = "lossy";
        String state = "queued"; // queued | waiting | running | done | failed
        long received = 0;
        long total = 0;
        String path = "";
        String error = "";
        String currentUrl = "";
        long createdAt = 0;

        JSONObject toJson() throws JSONException {
            JSONObject out = new JSONObject();
            out.put("id", id);
            out.put("urls", new JSONArray(urls));
            out.put("title", title);
            out.put("artist", artist);
            out.put("mime", mime);
            out.put("bytes", bytes);
            out.put("wifiOnly", wifiOnly);
            out.put("track", track);
            out.put("tier", tier);
            out.put("state", state);
            out.put("received", received);
            out.put("total", total);
            out.put("path", path);
            out.put("error", error);
            out.put("currentUrl", currentUrl);
            out.put("createdAt", createdAt);
            return out;
        }

        static Job fromJson(JSONObject in) {
            Job job = new Job();
            job.id = in.optString("id", "");
            JSONArray urls = in.optJSONArray("urls");
            if (urls != null) {
                for (int i = 0; i < urls.length(); i++) {
                    String url = urls.optString(i, "");
                    if (isHttp(url)) job.urls.add(url);
                }
            }
            job.title = in.optString("title", "");
            job.artist = in.optString("artist", "");
            job.mime = in.optString("mime", "audio/mpeg");
            job.bytes = in.optLong("bytes", 0L);
            job.wifiOnly = in.optBoolean("wifiOnly", false);
            job.track = in.optString("track", "");
            job.tier = in.optString("tier", "lossy");
            job.state = in.optString("state", "queued");
            job.received = in.optLong("received", 0L);
            job.total = in.optLong("total", 0L);
            job.path = in.optString("path", "");
            job.error = in.optString("error", "");
            job.currentUrl = in.optString("currentUrl", "");
            job.createdAt = in.optLong("createdAt", 0L);
            return job;
        }
    }

    interface Listener {
        void onEvent(String name, JSONObject data);
    }

    /** A change to one job, applied under the store lock. */
    private interface Change {
        void apply(Job job);
    }

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wakeLock;
    private volatile boolean working = false;
    private volatile Job active = null;
    private int doneNotifications = 0;
    private long lastNotification = 0;

    static void addListener(Listener listener) {
        if (listener != null && !listeners.contains(listener)) listeners.add(listener);
    }

    static void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    static boolean isHttp(String url) {
        return url != null && (url.startsWith("https://") || url.startsWith("http://"));
    }

    // ------------------------------------------------------------------ the job store
    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** A copy of the job list: callers change their copy and hand it back with store(). */
    private static List<Job> load(Context context) {
        synchronized (LOCK) {
            if (memory == null) {
                List<Job> jobs = new ArrayList<>();
                String raw = prefs(context).getString(KEY_JOBS, "[]");
                try {
                    JSONArray array = new JSONArray(raw);
                    for (int i = 0; i < array.length(); i++) {
                        JSONObject item = array.optJSONObject(i);
                        if (item == null) continue;
                        Job job = Job.fromJson(item);
                        if (!job.id.isEmpty()) jobs.add(job);
                    }
                } catch (JSONException ex) {
                    Log.w(TAG, "the saved download list could not be read", ex);
                }
                memory = jobs;
            }
            return new ArrayList<>(memory);
        }
    }

    private static void store(Context context, List<Job> jobs) {
        synchronized (LOCK) {
            JSONArray array = new JSONArray();
            List<Job> kept = new ArrayList<>();
            for (Job job : jobs) {
                try {
                    array.put(job.toJson());
                    kept.add(job);
                } catch (JSONException ignored) {
                    /* a job that cannot be written is not worth keeping */
                }
            }
            prefs(context).edit().putString(KEY_JOBS, array.toString()).apply();
            memory = kept;
        }
    }

    private static Job find(Context context, String id) {
        for (Job job : load(context)) if (job.id.equals(id)) return job;
        return null;
    }

    private static void change(Context context, String id, Change change) {
        synchronized (LOCK) {
            List<Job> jobs = load(context);
            for (Job job : jobs) {
                if (job.id.equals(id)) {
                    change.apply(job);
                    break;
                }
            }
            store(context, jobs);
        }
    }

    /** Every job the web layer may still need to know about. */
    static JSONArray listJobs(Context context) {
        JSONArray out = new JSONArray();
        for (Job job : load(context)) {
            try {
                JSONObject item = job.toJson();
                if (!job.track.isEmpty()) {
                    try {
                        item.put("track", new JSONObject(job.track));
                    } catch (JSONException ignored) {
                        item.remove("track");
                    }
                }
                out.put(item);
            } catch (JSONException ignored) {
                /* skip */
            }
        }
        return out;
    }

    /** Add (or replace) a job and start the service. */
    static void enqueue(Context context, Job job) {
        synchronized (LOCK) {
            List<Job> jobs = load(context);
            boolean replaced = false;
            for (int i = 0; i < jobs.size(); i++) {
                if (jobs.get(i).id.equals(job.id)) {
                    jobs.set(i, job);
                    replaced = true;
                    break;
                }
            }
            if (!replaced) jobs.add(job);
            store(context, jobs);
            cancelled.remove(job.id);
        }
        Intent intent = new Intent(context, TideDownloadService.class).setAction(ACTION_ENQUEUE).putExtra(EXTRA_ID, job.id);
        try {
            ContextCompat.startForegroundService(context, intent);
        } catch (Exception ex) {
            // Android refuses a foreground start from the background: the job stays queued and
            // is picked up the next time the app opens.
            Log.w(TAG, "the download service could not be started now", ex);
        }
    }

    /** Drop a job (queued, running or finished) and delete its files.  True when it existed. */
    static boolean remove(Context context, String id) {
        boolean found = false;
        synchronized (LOCK) {
            List<Job> jobs = load(context);
            for (Iterator<Job> it = jobs.iterator(); it.hasNext(); ) {
                Job job = it.next();
                if (!job.id.equals(id)) continue;
                found = true;
                it.remove();
                deleteFiles(context, job);
            }
            if (found) store(context, jobs);
            if (!cancelled.contains(id)) cancelled.add(id);
        }
        return found;
    }

    /** Delete a finished file the web layer has imported. */
    static boolean removeFile(Context context, String path) {
        if (path == null || path.isEmpty()) return false;
        try {
            File file = new File(path).getCanonicalFile();
            File root = context.getFilesDir().getCanonicalFile();
            if (!file.getPath().startsWith(root.getPath() + File.separator)) return false;
            return file.delete();
        } catch (IOException ex) {
            return false;
        }
    }

    private static void deleteFiles(Context context, Job job) {
        File dir = new File(context.getFilesDir(), "downloads");
        File part = new File(dir, fileName(job.id) + ".part");
        if (part.exists() && !part.delete()) Log.w(TAG, "could not delete " + part);
        if (!job.path.isEmpty()) removeFile(context, job.path);
    }

    private static String fileName(String id) {
        StringBuilder safe = new StringBuilder();
        for (int i = 0; i < id.length() && safe.length() < 96; i++) {
            char c = id.charAt(i);
            safe.append((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-' || c == '_' ? c : '_');
        }
        return safe + "-" + Integer.toHexString(id.hashCode());
    }

    private static String extension(String mime) {
        String type = mime == null ? "" : mime.toLowerCase();
        if (type.contains("mpeg") || type.contains("mp3")) return ".mp3";
        if (type.contains("ogg") || type.contains("opus")) return ".ogg";
        if (type.contains("flac")) return ".flac";
        if (type.contains("mp4") || type.contains("m4a") || type.contains("aac")) return ".m4a";
        if (type.contains("wav")) return ".wav";
        if (type.contains("webm")) return ".webm";
        return ".audio";
    }

    private static boolean isGone(Context context, String id) {
        synchronized (LOCK) {
            if (cancelled.contains(id)) return true;
        }
        return find(context, id) == null;
    }

    // ------------------------------------------------------------------ service
    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        // A job that was running when the process went away starts again from its last byte.
        for (Job job : load(this)) {
            if ("running".equals(job.state)) change(this, job.id, j -> j.state = "queued");
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createChannel();
        String action = intent == null ? null : intent.getAction();
        String id = intent == null ? null : intent.getStringExtra(EXTRA_ID);
        if (ACTION_CANCEL.equals(action) && id != null) {
            remove(this, id);
            refreshNotification();
            return START_STICKY;
        }
        if (!promote()) {
            // Android 12+ refuses a foreground start from the background.  The jobs stay
            // saved and are picked up the next time the app opens.
            stopSelf();
            return START_NOT_STICKY;
        }
        if (onWifi()) releaseWaiting();
        kick();
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        releaseWakeLock();
        worker.shutdownNow();
        super.onDestroy();
    }

    private synchronized void kick() {
        if (working) return;
        working = true;
        worker.execute(() -> {
            try {
                acquireWakeLock();
                drain();
            } catch (Exception ex) {
                Log.w(TAG, "the download queue stopped", ex);
            } finally {
                working = false;
                active = null;
                releaseWakeLock();
                // A job queued while the last one was finishing must not wait for the next start.
                if (nextJob() != null) kick();
                else main.post(this::finishIfIdle);
            }
        });
    }

    private void drain() {
        for (;;) {
            Job job = nextJob();
            if (job == null) return;
            if (job.wifiOnly && !onWifi()) {
                change(this, job.id, j -> j.state = "waiting");
                continue;
            }
            run(job);
        }
    }

    private Job nextJob() {
        for (Job job : load(this)) {
            if ("queued".equals(job.state) || "running".equals(job.state)) return job;
        }
        return null;
    }

    private void releaseWaiting() {
        for (Job job : load(this)) {
            if ("waiting".equals(job.state)) change(this, job.id, j -> j.state = "queued");
        }
    }

    private void finishIfIdle() {
        boolean waiting = false;
        for (Job job : load(this)) if ("waiting".equals(job.state)) waiting = true;
        if (waiting) {
            refreshNotification();
            main.postDelayed(() -> {
                if (onWifi()) releaseWaiting();
                kick();
            }, RECHECK_MS);
            return;
        }
        stopForeground(true);
        stopSelf();
    }

    private void run(Job job) {
        final String id = job.id;
        acquireWakeLock();
        change(this, id, j -> {
            j.state = "running";
            j.error = "";
        });
        job.state = "running";
        job.error = "";
        active = job;
        emit("progress", job);
        refreshNotification();

        File dir = new File(getFilesDir(), "downloads");
        if (!dir.exists() && !dir.mkdirs()) Log.w(TAG, "could not create " + dir);
        File part = new File(dir, fileName(id) + ".part");
        File dest = new File(dir, fileName(id) + extension(job.mime));

        String failure = null;
        boolean finished = false;
        for (String url : new ArrayList<>(job.urls)) {
            if (isGone(this, id)) {
                deleteQuietly(part);
                return;
            }
            try {
                boolean resume = url.equals(job.currentUrl) && part.exists() && part.length() > 0;
                if (!resume) truncate(part);
                change(this, id, j -> j.currentUrl = url);
                job.currentUrl = url;
                fetch(job, url, part);
                if (isGone(this, id)) {
                    deleteQuietly(part);
                    return;
                }
                if (dest.exists() && !dest.delete()) Log.w(TAG, "could not replace " + dest);
                if (!part.renameTo(dest)) throw new IOException("the finished file could not be stored");
                finished = true;
                break;
            } catch (IOException ex) {
                failure = ex.getMessage() == null ? ex.toString() : ex.getMessage();
                Log.w(TAG, "download failed (" + url + "): " + failure);
                truncate(part);
            }
        }

        if (isGone(this, id)) {
            deleteQuietly(part);
            return;
        }
        if (finished) {
            final long size = dest.length();
            change(this, id, j -> {
                j.state = "done";
                j.path = dest.getAbsolutePath();
                j.received = size;
                j.total = size;
                j.error = "";
            });
            job.state = "done";
            job.path = dest.getAbsolutePath();
            job.received = size;
            job.total = size;
            emit("done", job);
            notifyFinished(job.title, job.artist, size);
        } else {
            final String message = failure == null ? "The download failed" : failure;
            change(this, id, j -> {
                j.state = "failed";
                j.error = message;
            });
            job.state = "failed";
            job.error = message;
            emit("failed", job);
            notifyFailure(job.title, message);
        }
        active = null;
        refreshNotification();
    }

    /**
     * Read one address into `part`, in ranges, until the file is complete.  A 206 answer ends
     * where the server (or the relay) stops it, so the next range starts from the byte written.
     */
    private void fetch(Job job, String url, File part) throws IOException {
        final String id = job.id;
        long have = part.exists() ? part.length() : 0;
        job.received = have;
        int restarts = 0;
        boolean ranged = false; // the server has answered with a part of the file
        for (int range = 0; range < MAX_RANGES; range++) {
            if (isGone(this, id)) throw new IOException("cancelled");
            HttpURLConnection connection = open(url, have);
            try {
                int status = connection.getResponseCode();
                if (status == 416) {
                    // The server will not start at this offset.  After parts of the file were
                    // delivered that means the file is complete; otherwise it never honoured
                    // the range, so start over without one.
                    if (ranged || (job.bytes > 0 && have >= job.bytes)) return;
                    if (have == 0) throw new IOException("the server refused the request (416)");
                    truncate(part);
                    have = 0;
                    job.received = 0;
                    continue;
                }
                if (status != 200 && status != 206) throw new IOException("the server answered " + status);
                boolean partial = status == 206;
                long total = 0;
                if (partial) {
                    String contentRange = connection.getHeaderField("Content-Range");
                    if (contentRange == null) throw new IOException("a partial answer without Content-Range");
                    long start = rangeStart(contentRange);
                    if (start != have) {
                        // The answer does not continue our file: start over from the first byte.
                        if (++restarts > 2) throw new IOException("the server does not continue a range");
                        truncate(part);
                        have = 0;
                        job.received = 0;
                        continue;
                    }
                    total = rangeTotal(contentRange);
                } else {
                    if (have > 0) {
                        truncate(part);
                        have = 0;
                        job.received = 0;
                    }
                    total = headerLength(connection);
                }
                boolean openEnded = partial && total <= 0 && job.bytes <= 0; // length not told: ask for the rest
                if (total <= 0) total = job.bytes;
                job.total = total;
                if (partial) ranged = true;

                InputStream in = connection.getInputStream();
                FileOutputStream out = new FileOutputStream(part, true);
                try {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    long lastEmit = System.currentTimeMillis();
                    while ((read = in.read(buffer)) > 0) {
                        if (isGone(this, id)) throw new IOException("cancelled");
                        out.write(buffer, 0, read);
                        have += read;
                        job.received = have;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit > 400) {
                            lastEmit = now;
                            emit("progress", job);
                            refreshNotification();
                        }
                    }
                    out.flush();
                } finally {
                    try {
                        out.close();
                    } catch (IOException ignored) {
                        /* the bytes are already written */
                    }
                    try {
                        in.close();
                    } catch (IOException ignored) {
                        /* closing a broken stream */
                    }
                }
                emit("progress", job);
                if ((total > 0 && have < total) || openEnded) continue; // the body stopped early: ask for the rest
                return;
            } finally {
                connection.disconnect();
            }
        }
        throw new IOException("the file is too large to finish");
    }

    private HttpURLConnection open(String url, long have) throws IOException {
        String current = url;
        for (int hop = 0; hop < REDIRECTS; hop++) {
            HttpURLConnection connection = (HttpURLConnection) new URL(current).openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(30000);
            connection.setRequestProperty("Accept", "audio/*,*/*");
            connection.setRequestProperty("User-Agent", "AURA-TIDES/1.1 (Android)");
            if (have > 0) connection.setRequestProperty("Range", "bytes=" + have + "-");
            int status = connection.getResponseCode();
            if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                if (location == null || location.isEmpty()) throw new IOException("a redirect without an address");
                current = new URL(new URL(current), location).toString();
                continue;
            }
            return connection;
        }
        throw new IOException("too many redirects");
    }

    private static long rangeStart(String contentRange) {
        try {
            int dash = contentRange.indexOf('-');
            int space = contentRange.lastIndexOf(' ');
            if (dash < 0) return -1;
            return Long.parseLong(contentRange.substring(space + 1, dash).trim());
        } catch (RuntimeException ex) {
            return -1;
        }
    }

    private static long rangeTotal(String contentRange) {
        try {
            int slash = contentRange.lastIndexOf('/');
            if (slash < 0) return 0;
            String total = contentRange.substring(slash + 1).trim();
            return "*".equals(total) ? 0 : Long.parseLong(total);
        } catch (RuntimeException ex) {
            return 0;
        }
    }

    private static long headerLength(HttpURLConnection connection) {
        try {
            String length = connection.getHeaderField("Content-Length");
            return length == null ? 0 : Long.parseLong(length.trim());
        } catch (RuntimeException ex) {
            return 0;
        }
    }

    private static void truncate(File file) {
        if (!file.exists()) return;
        try (FileOutputStream out = new FileOutputStream(file, false)) {
            out.getChannel().truncate(0);
        } catch (IOException ex) {
            Log.w(TAG, "could not reset " + file, ex);
        }
    }

    private static void deleteQuietly(File file) {
        if (file.exists() && !file.delete()) Log.w(TAG, "could not delete " + file);
    }

    private boolean onWifi() {
        ConnectivityManager manager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (manager == null) return true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Network network = manager.getActiveNetwork();
            if (network == null) return false;
            NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
            if (capabilities == null) return false;
            return capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET);
        }
        // Android 5.1: the older network info.
        NetworkInfo info = manager.getActiveNetworkInfo();
        if (info == null || !info.isConnected()) return false;
        int type = info.getType();
        return type == ConnectivityManager.TYPE_WIFI || type == ConnectivityManager.TYPE_ETHERNET;
    }

    // ------------------------------------------------------------------ notifications
    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Downloads", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Progress and completion of offline downloads");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private PendingIntent openApp() {
        Intent intent = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, 0, intent, flags);
    }

    private Notification progressNotification() {
        int running = 0;
        int waiting = 0;
        long received = 0;
        long total = 0;
        String current = "";
        List<Job> jobs = load(this);
        for (Job job : jobs) {
            if ("running".equals(job.state) || "queued".equals(job.state)) {
                running += 1;
                received += job.received;
                total += job.total > 0 ? job.total : job.bytes;
                if ("running".equals(job.state) && current.isEmpty()) current = job.title;
            } else if ("waiting".equals(job.state)) {
                waiting += 1;
            }
        }
        String text;
        if (running == 0 && waiting > 0) text = "Waiting for Wi-Fi";
        else if (running > 1) text = running + " tracks" + (current.isEmpty() ? "" : " · " + current);
        else text = current.isEmpty() ? "Preparing…" : current;

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_tide)
            .setContentTitle("AURA-TIDES downloads")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openApp());
        if (running > 0 && total > 0) builder.setProgress(1000, (int) Math.min(1000, received * 1000 / total), false);
        else if (running > 0) builder.setProgress(1000, 0, true);
        return builder.build();
    }

    /** Move to the foreground; false when the system refuses (a start from the background). */
    private boolean promote() {
        Notification notification = progressNotification();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            lastNotification = System.currentTimeMillis();
            return true;
        } catch (Exception ex) {
            // Android 12+ can refuse a foreground start that comes from the background.
            Log.w(TAG, "the download service could not move to the foreground", ex);
            return false;
        }
    }

    private void refreshNotification() {
        long now = System.currentTimeMillis();
        if (now - lastNotification < 700) return;
        lastNotification = now;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.notify(NOTIFICATION_ID, progressNotification());
    }

    private void notifyFinished(String title, String artist, long size) {
        String text = (artist == null || artist.isEmpty() ? "" : artist + " · ") + (size / 1048576.0 >= 1 ? String.format(java.util.Locale.US, "%.1f MB", size / 1048576.0) : Math.max(1, size / 1024) + " KB");
        post(DONE_NOTIFICATION_ID + (doneNotifications++ % 40), new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_tide)
            .setContentTitle("Downloaded · " + (title == null || title.isEmpty() ? "Track" : title))
            .setContentText(text)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(openApp())
            .build());
    }

    private void notifyFailure(String title, String message) {
        post(DONE_NOTIFICATION_ID + (doneNotifications++ % 40), new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_tide)
            .setContentTitle("Download failed · " + (title == null || title.isEmpty() ? "Track" : title))
            .setContentText(message == null ? "Try again from the app" : message)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(openApp())
            .build());
    }

    private void post(int id, Notification notification) {
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.notify(id, notification);
    }

    /** Keep the processor awake while bytes are moving (the screen may be off). */
    private void acquireWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) return;
        PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (power == null) return;
        try {
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AuraTides:download");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire(30 * 60 * 1000L); // renewed by every job; never held for ever
        } catch (Exception ex) {
            wakeLock = null;
            Log.w(TAG, "no wake lock for the download", ex);
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
    }

    // ------------------------------------------------------------------ events to the web layer
    private void emit(String event, Job job) {
        JSONObject data = new JSONObject();
        try {
            data.put("id", job.id);
            data.put("received", job.received);
            data.put("total", job.total);
            data.put("fraction", job.total > 0 ? Math.min(1.0, (double) job.received / (double) job.total) : 0.0);
            data.put("state", job.state);
            data.put("title", job.title);
            if ("done".equals(event)) {
                data.put("path", job.path);
                data.put("bytes", job.received);
                data.put("mime", job.mime);
                data.put("tier", job.tier);
                data.put("track", job.track);
            }
            if ("failed".equals(event)) data.put("message", job.error);
        } catch (JSONException ignored) {
            /* an event without its fields is dropped by the page */
        }
        for (Listener listener : listeners) {
            try {
                listener.onEvent(event, data);
            } catch (Exception ignored) {
                /* one bad listener must not stop a download */
            }
        }
    }
}
