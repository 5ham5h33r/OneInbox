package com.shamsheer.oneinbox;

import android.app.Activity;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;

/**
 * Google's own sign-in page. You type your password into Google's page, not into OneInbox. When
 * Google sends you on to Messages for web, the sign-in cookies go to the engine, which stores them
 * encrypted, and are then removed from this browser.
 */
public final class SignInActivity extends Activity {
    private static final String DONE = "https://messages.google.com/web/config";
    private static final String START = "https://accounts.google.com/AccountChooser?continue=" + DONE;
    private static final String[] NEEDED = {"SID", "HSID", "SSID", "OSID", "APISID", "SAPISID"};
    private static final String[] USEFUL = {"__Secure-1PSIDTS"};

    private LinearLayout root;
    private WebView web;
    private TextView where;
    private ProgressBar progress;
    private boolean finished;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE); // no screenshots of a password page
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        setContentView(root);
        Screens.fit(this, root);
        boolean dark = Screens.startDark(this);
        Screens.dark(this, root, dark);

        where = new TextView(this);
        where.setGravity(Gravity.CENTER_VERTICAL);
        where.setTextSize(15);
        where.setTextColor(dark ? 0xFFFAFAFF : 0xFF010102);
        int pad = Math.round(16 * getResources().getDisplayMetrics().density);
        where.setPadding(pad, pad, pad, pad);
        where.setText("accounts.google.com");
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        web = new WebView(this);
        root.addView(where, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        root.addView(progress, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, pad / 4));
        root.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView v, int percent) {
                progress.setProgress(percent);
                progress.setVisibility(percent == 100 ? View.INVISIBLE : View.VISIBLE);
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                return !"https".equals(request.getUrl().getScheme());
            }

            @Override
            public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                where.setText(Uri.parse(url).getHost());
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                collect(url);
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    where.setText("No connection. Go back and try again.");
                }
            }
        });
        forget(new Runnable() {
            @Override
            public void run() {
                web.loadUrl(START);
            }
        });
    }

    /** Reads the cookies once Google has finished signing you in. */
    private void collect(String url) {
        if (finished || !url.startsWith(DONE)) {
            return;
        }
        String all = CookieManager.getInstance().getCookie(DONE);
        JSONObject cookies = new JSONObject();
        try {
            for (String name : NEEDED) {
                String value = find(all, name);
                if (value == null) {
                    return; // not signed in yet
                }
                cookies.put(name, value);
            }
            for (String name : USEFUL) {
                cookies.putOpt(name, find(all, name));
            }
        } catch (JSONException e) {
            return;
        }
        finished = true;
        web.setVisibility(View.INVISIBLE);
        where.setText("Signed in. Connecting to your phone…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                String problem = null;
                try {
                    Engine.post("/api/pair/google", new JSONObject().put("cookies", cookies));
                } catch (IOException | JSONException e) {
                    problem = e.getMessage();
                }
                String said = problem;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (said != null) {
                            Toast.makeText(SignInActivity.this, "Couldn't connect: " + said, Toast.LENGTH_LONG).show();
                        }
                        leave();
                    }
                });
            }
        }, "sign-in").start();
    }

    static String find(String cookies, String name) {
        if (cookies != null) {
            for (String part : cookies.split(";")) {
                String pair = part.trim();
                if (pair.startsWith(name + "=")) {
                    String value = pair.substring(name.length() + 1);
                    return value.isEmpty() ? null : value;
                }
            }
        }
        return null;
    }

    private void leave() {
        forget(new Runnable() {
            @Override
            public void run() {
                finish();
            }
        });
    }

    /** Clears this browser, so the engine's encrypted copy is the only one. */
    private void forget(Runnable then) {
        web.clearCache(true);
        WebStorage.getInstance().deleteAllData();
        CookieManager.getInstance().removeAllCookies(new ValueCallback<Boolean>() {
            @Override
            public void onReceiveValue(Boolean removed) {
                CookieManager.getInstance().flush();
                if (!isDestroyed()) {
                    then.run();
                }
            }
        });
    }

    @Override
    public void onBackPressed() {
        if (!finished && web.canGoBack()) {
            web.goBack();
        } else if (!finished) {
            leave();
        }
    }

    @Override
    protected void onDestroy() {
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
