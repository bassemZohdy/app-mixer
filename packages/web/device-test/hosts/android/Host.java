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
        view.setWebViewClient(new WebViewClient() {
            /** The page has its cookie from the server now. The WebView alone would write it to the disk half a minute later, and the app may end before. */
            @Override
            public void onPageFinished(WebView finished, String url) {
                CookieManager.getInstance().flush();
            }
        });
        setContentView(view);
        view.loadUrl(getIntent().getDataString());
    }

    /** Android may end an app in the background at any time, also just after a page has received another cookie. */
    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }
}
