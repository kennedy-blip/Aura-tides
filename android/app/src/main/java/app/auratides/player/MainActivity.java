package app.auratides.player;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The app's own plugins (haptics, background downloads, the media notification) must be
        // known before the bridge is built, which happens in super.onCreate().
        registerPlugin(TideHaptics.class);
        registerPlugin(TideDownloads.class);
        registerPlugin(TideMedia.class);
        super.onCreate(savedInstanceState);
    }

    /**
     * Android's back button.  The web app answers first (`__auraBack`: an open sheet closes),
     * then the page goes back through its history, and on the first page the app closes.
     * (Capacitor's own default is to close the app from anywhere.)
     */
    @Override
    public void onBackPressed() {
        Bridge bridge = getBridge();
        WebView webView = bridge == null ? null : bridge.getWebView();
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
            "(function(){try{return !!(window.__auraBack&&window.__auraBack())}catch(e){return false}})()",
            value -> {
                if ("true".equals(value)) return;
                if (webView.canGoBack()) webView.goBack();
                else finish();
            }
        );
    }
}
