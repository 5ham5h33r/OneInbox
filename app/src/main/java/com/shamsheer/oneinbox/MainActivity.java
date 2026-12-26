package com.shamsheer.oneinbox;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.HapticFeedbackConstants;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;

/** Shows the engine's screens. The page only ever comes from the engine on this phone. */
public final class MainActivity extends Activity implements Engine.Listener {
    private static final int PICK_FILE = 1;
    private static final String MESSAGES_APP = "com.google.android.apps.messaging";

    private FrameLayout root;
    private WebView web;
    private String address;
    private String openChat;
    private boolean loaded;
    private volatile String insets = "0,0"; // status bar and navigation bar, in dp
    private ValueCallback<Uri[]> picking;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        setContentView(root);
        Screens.fill(this, root, new Screens.Room() {
            @Override
            public void changed(int top, int bottom) {
                String now = top + "," + bottom;
                if (!now.equals(insets)) {
                    insets = now;
                    if (loaded) {
                        js("oneInboxInsets(" + now + ")");
                    }
                }
            }
        });
        Screens.dark(this, root, Screens.startDark(this));

        web = new WebView(this);
        web.setBackgroundColor(0);
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                return !isEngine(request.getUrl().toString()); // nothing else may load here
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                loaded = isEngine(url);
                if (loaded) {
                    js("oneInboxInsets(" + insets + ")"); // they may have changed while it loaded
                }
                showChat();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (picking != null) {
                    picking.onReceiveValue(null);
                }
                picking = callback;
                try {
                    startActivityForResult(params.createIntent(), PICK_FILE);
                } catch (ActivityNotFoundException e) {
                    picking = null;
                    callback.onReceiveValue(null);
                    toast("No app can pick a file");
                }
                return true;
            }
        });

        readIntent(getIntent());
        EngineService.start(this);
        Engine.listen(this);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 0);
        }
    }

    private boolean isEngine(String url) {
        return address != null && url != null && url.startsWith(address + "/");
    }

    @Override
    public void onReady(String at) {
        address = at;
        loaded = false;
        web.loadUrl(at + "/");
    }

    private void readIntent(Intent intent) {
        Uri uri = intent.getData();
        if (uri != null && "oneinbox".equals(uri.getScheme())) {
            openChat = uri.getLastPathSegment();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        readIntent(intent);
        showChat();
    }

    private void showChat() {
        if (loaded && openChat != null) {
            js("oneInboxOpen(" + JSONObject.quote(openChat) + ")");
            openChat = null;
        }
    }

    private void js(String code) {
        web.evaluateJavascript(code, null);
    }

    @Override
    public void onConfigurationChanged(Configuration now) {
        super.onConfigurationChanged(now);
        if (loaded) {
            js("oneInboxNight(" + Screens.night(now) + ")");
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        if (loaded) {
            js("oneInboxPaused(false)");
        }
    }

    @Override
    protected void onPause() {
        if (loaded) {
            js("oneInboxPaused(true)");
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        Engine.unlisten(this);
        if (picking != null) {
            picking.onReceiveValue(null);
            picking = null;
        }
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (!loaded) {
            moveTaskToBack(true);
            return;
        }
        web.evaluateJavascript("oneInboxBack()", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String handled) {
                if (!"true".equals(handled)) {
                    moveTaskToBack(true);
                }
            }
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_FILE && picking != null) {
            picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            picking = null;
        }
    }

    private void toast(String text) {
        Toast.makeText(this, text, Toast.LENGTH_SHORT).show();
    }

    private void launch(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException e) {
            toast("Couldn't open that");
        }
    }

    /** What the screens can ask Android to do. These calls arrive on a background thread. */
    private final class Bridge {
        @JavascriptInterface
        public String token() {
            Engine.Link link = Engine.link();
            return link == null ? "" : link.token;
        }

        @JavascriptInterface
        public void signIn() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    launch(new Intent(MainActivity.this, SignInActivity.class));
                }
            });
        }

        @JavascriptInterface
        public void setDark(boolean dark) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Screens.dark(MainActivity.this, root, dark);
                    Screens.rememberDark(MainActivity.this, dark);
                }
            });
        }

        /** The look to use until the settings have loaded. */
        @JavascriptInterface
        public boolean lastDark() {
            return Screens.startDark(MainActivity.this);
        }

        /** Whether the phone is in dark mode. */
        @JavascriptInterface
        public boolean night() {
            return Screens.night(getResources().getConfiguration());
        }

        @JavascriptInterface
        public String insets() {
            return insets;
        }

        /** A small tap you can feel. Android leaves it out when touch vibration is off. */
        @JavascriptInterface
        public void tick() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    root.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                }
            });
        }

        @JavascriptInterface
        public void copy(String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("OneInbox", text));
                }
            });
        }

        /** Opens the phone app with the number filled in. You still press call yourself. */
        @JavascriptInterface
        public void dial(String number) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    launch(new Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)));
                }
            });
        }

        @JavascriptInterface
        public void openLink(String url) {
            Uri uri = Uri.parse(url);
            if ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme())) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        launch(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
                    }
                });
            }
        }

        @JavascriptInterface
        public void openMessages() {
            Intent i = getPackageManager().getLaunchIntentForPackage(MESSAGES_APP);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (i == null) {
                        toast("Google Messages isn't installed");
                    } else {
                        launch(i);
                    }
                }
            });
        }

        @JavascriptInterface
        public void notificationSettings() {
            settingsFor(getPackageName());
        }

        @JavascriptInterface
        public void messagesNotificationSettings() {
            settingsFor(MESSAGES_APP);
        }

        private void settingsFor(String app) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    launch(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, app));
                }
            });
        }

        @JavascriptInterface
        public boolean batteryOk() {
            return getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName());
        }

        @JavascriptInterface
        public void batterySettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    launch(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                }
            });
        }

        @JavascriptInterface
        public void saveFile(String name, String mime, String base64) {
            String said;
            Uri uri = null;
            try {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_"));
                v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) {
                    throw new IOException("no place to save it");
                }
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    out.write(Base64.decode(base64, Base64.DEFAULT));
                }
                said = "Saved to Downloads";
            } catch (IOException | RuntimeException e) {
                if (uri != null) {
                    getContentResolver().delete(uri, null, null);
                }
                said = "Couldn't save the file";
            }
            String text = said;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    toast(text);
                }
            });
        }
    }
}
