package app.auratides.player;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaControllerCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * AURA-TIDES · the media notification.
 *
 * A foreground service (type mediaPlayback) with a MediaSession: the track, its artwork and
 * play / pause / next / previous on the lock screen, in the shade, on a headset button and on
 * the car's controls.  The sound itself is mixed by the web view (Web Audio); the buttons are
 * forwarded to the page as `action` events and the page drives the player.
 */
public class TideMediaService extends Service {

    private static final String TAG = "TideMedia";
    private static final String CHANNEL_ID = "tide_playback";
    private static final int NOTIFICATION_ID = 4102;

    static final String ACTION_START = "app.auratides.player.action.MEDIA_START";
    static final String ACTION_UPDATE = "app.auratides.player.action.MEDIA_UPDATE";
    static final String ACTION_STOP = "app.auratides.player.action.MEDIA_STOP";
    static final String ACTION_DISMISS = "app.auratides.player.action.MEDIA_DISMISS";
    static final String ACTION_PLAY = "app.auratides.player.action.PLAY";
    static final String ACTION_PAUSE = "app.auratides.player.action.PAUSE";
    static final String ACTION_NEXT = "app.auratides.player.action.NEXT";
    static final String ACTION_PREVIOUS = "app.auratides.player.action.PREVIOUS";

    static final String EXTRA_TITLE = "title";
    static final String EXTRA_ARTIST = "artist";
    static final String EXTRA_ALBUM = "album";
    static final String EXTRA_ARTWORK = "artwork";
    static final String EXTRA_PLAYING = "playing";
    static final String EXTRA_POSITION = "position"; // milliseconds
    static final String EXTRA_DURATION = "duration"; // milliseconds

    interface Listener {
        void onEvent(String name, JSONObject data);
    }

    private static final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    static volatile boolean running = false;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private MediaSessionCompat session;
    private String title = "AURA-TIDES";
    private String artist = "";
    private String album = "";
    private String artworkUrl = "";
    private String artworkLoaded = "";
    private Bitmap artwork;
    private boolean playing = false;
    private long position = 0;
    private long duration = 0;

    static void addListener(Listener listener) {
        if (listener != null && !listeners.contains(listener)) listeners.add(listener);
    }

    static void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    private final MediaSessionCompat.Callback callback = new MediaSessionCompat.Callback() {
        @Override
        public void onPlay() {
            emit("play", -1);
        }

        @Override
        public void onPause() {
            emit("pause", -1);
        }

        @Override
        public void onSkipToNext() {
            emit("next", -1);
        }

        @Override
        public void onSkipToPrevious() {
            emit("previous", -1);
        }

        @Override
        public void onSeekTo(long pos) {
            emit("seek", pos);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        session = new MediaSessionCompat(this, "AuraTides");
        session.setFlags(MediaSessionCompat.FLAG_HANDLES_MEDIA_BUTTONS | MediaSessionCompat.FLAG_HANDLES_TRANSPORT_CONTROLS);
        session.setCallback(callback, main);
        session.setActive(true);
        running = true;
        updateSession();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_UPDATE : intent.getAction();
        if (action == null) action = ACTION_UPDATE;
        if (ACTION_STOP.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_DISMISS.equals(action)) {
            // Swiped away: the page stops the music too.
            emit("stop", -1);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (session == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        MediaControllerCompat.TransportControls controls = session.getController().getTransportControls();
        if (ACTION_PLAY.equals(action)) {
            controls.play();
            return START_NOT_STICKY;
        }
        if (ACTION_PAUSE.equals(action)) {
            controls.pause();
            return START_NOT_STICKY;
        }
        if (ACTION_NEXT.equals(action)) {
            controls.skipToNext();
            return START_NOT_STICKY;
        }
        if (ACTION_PREVIOUS.equals(action)) {
            controls.skipToPrevious();
            return START_NOT_STICKY;
        }
        if (intent != null) apply(intent);
        promote();
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        io.shutdownNow();
        try {
            stopForeground(true);
        } catch (Exception ignored) {
            /* already gone */
        }
        if (session != null) {
            session.setActive(false);
            session.release();
            session = null;
        }
        super.onDestroy();
    }

    private void apply(Intent intent) {
        if (intent.hasExtra(EXTRA_TITLE)) title = value(intent.getStringExtra(EXTRA_TITLE), "AURA-TIDES");
        if (intent.hasExtra(EXTRA_ARTIST)) artist = value(intent.getStringExtra(EXTRA_ARTIST), "");
        if (intent.hasExtra(EXTRA_ALBUM)) album = value(intent.getStringExtra(EXTRA_ALBUM), "");
        if (intent.hasExtra(EXTRA_PLAYING)) playing = intent.getBooleanExtra(EXTRA_PLAYING, playing);
        if (intent.hasExtra(EXTRA_POSITION)) position = Math.max(0, intent.getLongExtra(EXTRA_POSITION, position));
        if (intent.hasExtra(EXTRA_DURATION)) duration = Math.max(0, intent.getLongExtra(EXTRA_DURATION, duration));
        String art = intent.getStringExtra(EXTRA_ARTWORK);
        if (art != null && !art.equals(artworkUrl)) {
            artworkUrl = art;
            artwork = null;
            loadArtwork(art);
        }
        updateSession();
    }

    private static String value(String text, String fallback) {
        return text == null || text.isEmpty() ? fallback : text;
    }

    private void updateSession() {
        if (session == null) return;
        MediaMetadataCompat.Builder metadata = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, album);
        if (duration > 0) metadata.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, duration);
        if (artwork != null) metadata.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, artwork);
        session.setMetadata(metadata.build());
        long actions = PlaybackStateCompat.ACTION_PLAY
            | PlaybackStateCompat.ACTION_PAUSE
            | PlaybackStateCompat.ACTION_PLAY_PAUSE
            | PlaybackStateCompat.ACTION_SKIP_TO_NEXT
            | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
            | PlaybackStateCompat.ACTION_SEEK_TO;
        session.setPlaybackState(
            new PlaybackStateCompat.Builder()
                .setActions(actions)
                .setState(playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED, position, playing ? 1f : 0f)
                .build()
        );
    }

    // ------------------------------------------------------------------ notification
    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Playback", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("The track that is playing, with its controls");
        channel.setShowBadge(false);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(channel);
    }

    private PendingIntent servicePending(String action, int requestCode) {
        Intent intent = new Intent(this, TideMediaService.class).setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private PendingIntent openApp() {
        Intent intent = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, 0, intent, flags);
    }

    private Notification buildNotification() {
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_tide)
            .setContentTitle(title)
            .setContentText(artist)
            .setSubText(album)
            .setLargeIcon(artwork)
            .setContentIntent(openApp())
            .setDeleteIntent(servicePending(ACTION_DISMISS, 4))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setOngoing(playing)
            .addAction(new NotificationCompat.Action(android.R.drawable.ic_media_previous, "Previous", servicePending(ACTION_PREVIOUS, 3)))
            .addAction(
                playing
                    ? new NotificationCompat.Action(android.R.drawable.ic_media_pause, "Pause", servicePending(ACTION_PAUSE, 1))
                    : new NotificationCompat.Action(android.R.drawable.ic_media_play, "Play", servicePending(ACTION_PLAY, 2))
            )
            .addAction(new NotificationCompat.Action(android.R.drawable.ic_media_next, "Next", servicePending(ACTION_NEXT, 5)));
        if (session != null) {
            builder.setStyle(
                new androidx.media.app.NotificationCompat.MediaStyle()
                    .setMediaSession(session.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2)
            );
        }
        return builder.build();
    }

    private void promote() {
        Notification notification = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception ex) {
            // Android 12+ refuses a foreground start from the background; the notification is
            // still posted and the web view keeps playing.
            Log.w(TAG, "the playback service could not move to the foreground", ex);
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) manager.notify(NOTIFICATION_ID, notification);
        }
    }

    // ------------------------------------------------------------------ artwork
    private void loadArtwork(String url) {
        if (url.isEmpty() || url.equals(artworkLoaded)) return;
        artworkLoaded = url;
        io.execute(() -> {
            final Bitmap loaded = fetchBitmap(url);
            main.post(() -> {
                if (session == null || !url.equals(artworkLoaded)) return; // gone, or another track took over
                artwork = loaded;
                updateSession();
                promote();
            });
        });
    }

    private Bitmap fetchBitmap(String url) {
        if (url.contains("..")) return null;
        InputStream in = null;
        HttpURLConnection connection = null;
        try {
            if (url.startsWith("/")) {
                // A file of the app itself (the bundled catalog): read it from the APK.
                in = getAssets().open("public" + url);
            } else {
                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(12000);
                connection.setRequestProperty("User-Agent", "AURA-TIDES/1.1 (Android)");
                if (connection.getResponseCode() != 200) return null;
                in = connection.getInputStream();
            }
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = 2;
            return BitmapFactory.decodeStream(in, null, options);
        } catch (Exception ex) {
            Log.w(TAG, "artwork not loaded: " + ex.getMessage());
            return null;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                    /* done with it */
                }
            }
            if (connection != null) connection.disconnect();
        }
    }

    // ------------------------------------------------------------------ events to the web layer
    private void emit(String action, long positionMs) {
        JSONObject data = new JSONObject();
        try {
            data.put("action", action);
            if (positionMs >= 0) data.put("position", positionMs / 1000.0);
        } catch (JSONException ignored) {
            /* nothing to send */
        }
        for (Listener listener : listeners) {
            try {
                listener.onEvent("action", data);
            } catch (Exception ignored) {
                /* one bad listener must not stop playback */
            }
        }
    }
}
