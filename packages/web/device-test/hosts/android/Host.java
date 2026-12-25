package dev.appmixer.storagehost;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Shows the page whose address is the data of the intent. */
public final class Host extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView view = new WebView(this);
        view.getSettings().setJavaScriptEnabled(true);
        view.getSettings().setDomStorageEnabled(true);
        view.setWebViewClient(new WebViewClient());
        setContentView(view);
        view.loadUrl(getIntent().getDataString());
    }

    /** Android may end an app in the background at any time, and a WebView writes cookies to the disk some time after they have changed. */
    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }
}
