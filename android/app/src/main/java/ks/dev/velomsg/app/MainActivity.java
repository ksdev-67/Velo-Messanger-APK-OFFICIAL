package ks.dev.velomsg.app;

import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onStart() {
        super.onStart();
        // The app is designed in fixed sizes: ignore the phone's "font size" setting so the layout
        // (for example the one-line "Velo Business" title) looks the same on every phone.
        try {
            WebView web = getBridge().getWebView();
            if (web != null) {
                WebSettings settings = web.getSettings();
                settings.setTextZoom(100);
            }
        } catch (Exception ignored) { }
    }
}
