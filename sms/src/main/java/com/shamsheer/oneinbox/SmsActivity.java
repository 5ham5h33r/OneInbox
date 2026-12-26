package com.shamsheer.oneinbox;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.res.Configuration;
import android.database.ContentObserver;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.ContactsContract;
import android.provider.Settings;
import android.view.HapticFeedbackConstants;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Hosts the shared inbox screens from the APK. No web server or browser sign-in is needed. */
public final class SmsActivity extends Activity {
    private static final String ORIGIN = "https://oneinbox.local";
    private static final int ACCESS = 1;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService requests = Executors.newSingleThreadExecutor();
    private final ContentObserver observer = new ContentObserver(main) {
        @Override
        public void onChange(boolean selfChange) {
            refresh();
        }
    };
    private FrameLayout root;
    private WebView web;
    private SmsStore store;
    private boolean loaded;
    private boolean observing;
    private volatile boolean resumed;
    private String pendingChat;
    private volatile String insets = "0,0";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        store = SmsStore.from(this);
        root = new FrameLayout(this);
        setContentView(root);
        Screens.fill(this, root, (top, bottom) -> {
            insets = top + "," + bottom;
            if (loaded) {
                js("oneInboxInsets(" + insets + ")");
            }
        });
        Screens.dark(this, root, Screens.startDark(this));

        web = new WebView(this);
        web.setBackgroundColor(0);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setBlockNetworkLoads(true);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (!"GET".equals(request.getMethod()) || !ORIGIN.equals(url.getScheme() + "://" + url.getEncodedAuthority())) {
                    return missing();
                }
                String path = url.getPath();
                if (path == null) {
                    return missing();
                }
                String asset;
                String type;
                switch (path) {
                    case "/": asset = "index.html"; type = "text/html"; break;
                    case "/app.js": asset = "app.js"; type = "application/javascript"; break;
                    case "/app.css": asset = "app.css"; type = "text/css"; break;
                    default: return missing();
                }
                try {
                    return new WebResourceResponse(type, "UTF-8", 200, "OK", Map.of(
                            "Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
                            "Cache-Control", "no-store",
                            "X-Content-Type-Options", "nosniff"), getAssets().open(asset));
                } catch (IOException e) {
                    return missing();
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                loaded = (ORIGIN + "/").equals(url);
                if (loaded) {
                    js("oneInboxInsets(" + insets + ")");
                    showPendingChat();
                }
            }
        });
        readIntent(getIntent());
        web.loadUrl(ORIGIN + "/");
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Map.of(),
                new ByteArrayInputStream(new byte[0]));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        readIntent(intent);
        showPendingChat();
    }

    private void readIntent(Intent intent) {
        Uri uri = intent.getData();
        if (uri != null && "oneinbox-sms".equals(uri.getScheme()) && "chat".equals(uri.getHost())) {
            pendingChat = uri.getLastPathSegment();
        }
    }

    private void showPendingChat() {
        if (loaded && pendingChat != null) {
            js("oneInboxOpen(" + JSONObject.quote(pendingChat) + ")");
            pendingChat = null;
        }
    }

    private void js(String script) {
        if (web != null) {
            web.evaluateJavascript(script, null);
        }
    }

    private void refresh() {
        if (loaded) {
            js("oneInboxSmsRefresh()");
        }
    }

    private void observe() {
        if (!observing && resumed && store.has(Manifest.permission.READ_SMS)) {
            getContentResolver().registerContentObserver(SmsStore.SMS, true, observer);
            observing = true;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        web.onResume();
        observe();
        if (loaded) {
            js("oneInboxPaused(false)");
        }
    }

    @Override
    protected void onPause() {
        resumed = false;
        store.activeChat = "";
        if (observing) {
            getContentResolver().unregisterContentObserver(observer);
            observing = false;
        }
        if (loaded) {
            js("oneInboxPaused(true)");
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        requests.shutdownNow();
        root.removeView(web);
        web.destroy();
        web = null;
        super.onDestroy();
    }

    @Override
    public void onConfigurationChanged(Configuration now) {
        super.onConfigurationChanged(now);
        if (loaded) {
            js("oneInboxNight(" + Screens.night(now) + ")");
        }
    }

    @Override
    public void onBackPressed() {
        if (!loaded) {
            moveTaskToBack(true);
        } else {
            web.evaluateJavascript("oneInboxBack()", handled -> {
                if (!"true".equals(handled)) {
                    moveTaskToBack(true);
                }
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (request == ACCESS) {
            observe();
            refresh();
        }
    }

    private void requestAccess() {
        List<String> permissions = new ArrayList<>();
        for (String name : List.of(Manifest.permission.READ_SMS, Manifest.permission.SEND_SMS,
                Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_CONTACTS)) {
            if (!store.has(name)) {
                permissions.add(name);
            }
        }
        if (Build.VERSION.SDK_INT >= 33 && !store.has(Manifest.permission.POST_NOTIFICATIONS)) {
            permissions.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (permissions.isEmpty()) {
            refresh();
        } else {
            requestPermissions(permissions.toArray(new String[0]), ACCESS);
        }
    }

    private void launch(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException e) {
            Toast.makeText(this, "Couldn't open that", Toast.LENGTH_SHORT).show();
        }
    }

    private final class Bridge {
        @JavascriptInterface
        public void requestSms(int id, String method, String path, String body) {
            requests.execute(() -> {
                JSONObject result;
                try {
                    Uri uri = Uri.parse(path);
                    JSONObject data = body.isEmpty() ? new JSONObject() : new JSONObject(body);
                    if ("/api/active".equals(uri.getPath()) && !resumed) {
                        data.put("chatId", "");
                    }
                    Object payload = store.request(method, uri, data);
                    result = new JSONObject().put("data", payload == null ? JSONObject.NULL : payload);
                } catch (JSONException | IllegalArgumentException | IllegalStateException e) {
                    result = error(e.getMessage());
                } catch (SecurityException e) {
                    result = error("Android denied access. Check OneInbox's app permissions.");
                }
                String encoded = JSONObject.quote(result.toString()).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
                main.post(() -> js("oneInboxSmsResult(" + id + ",JSON.parse(" + encoded + "))"));
            });
        }

        private JSONObject error(String reason) {
            try {
                return new JSONObject().put("error", reason == null ? "SMS request failed" : reason);
            } catch (JSONException impossible) {
                throw new AssertionError(impossible);
            }
        }

        @JavascriptInterface
        public void smsPermissions() {
            main.post(SmsActivity.this::requestAccess);
        }

        @JavascriptInterface
        public void appSettings() {
            main.post(() -> launch(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))));
        }

        @JavascriptInterface
        public void notificationSettings() {
            main.post(() -> launch(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())));
        }

        @JavascriptInterface
        public void setDark(boolean dark) {
            main.post(() -> {
                Screens.dark(SmsActivity.this, root, dark);
                Screens.rememberDark(SmsActivity.this, dark);
            });
        }

        @JavascriptInterface
        public boolean lastDark() {
            return Screens.startDark(SmsActivity.this);
        }

        @JavascriptInterface
        public boolean night() {
            return Screens.night(getResources().getConfiguration());
        }

        @JavascriptInterface
        public String insets() {
            return insets;
        }

        @JavascriptInterface
        public void tick() {
            main.post(() -> root.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS));
        }

        @JavascriptInterface
        public void copy(String text) {
            main.post(() -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("OneInbox SMS", text)));
        }

        @JavascriptInterface
        public void dial(String number) {
            main.post(() -> launch(new Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null))));
        }

        @JavascriptInterface
        public void openLink(String url) {
            Uri uri = Uri.parse(url);
            if ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme())) {
                main.post(() -> launch(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)));
            }
        }
    }
}
