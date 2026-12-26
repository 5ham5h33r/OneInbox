package com.shamsheer.oneinbox;

import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;

/** Keeps the engine running and turns its alerts into notifications. */
public final class EngineService extends Service {
    private static final int ONGOING_ID = 1;

    private volatile boolean stopping;
    private volatile Process process;
    private Thread runner;
    private ConnectivityManager.NetworkCallback network;
    private String shown = "";

    static void start(Context context) {
        try {
            context.startForegroundService(new Intent(context, EngineService.class));
        } catch (IllegalStateException e) {
            // Android can refuse this while the app is in the background. Opening the app starts it.
            Log.w(Engine.TAG, "Android didn't allow a background start");
        }
    }

    static boolean wasSignedIn(Context context) {
        return context.getSharedPreferences("app", MODE_PRIVATE).getBoolean("signedIn", false);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Alerts.createChannels(this);
        int type = Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING : 0;
        try {
            startForeground(ONGOING_ID, Alerts.ongoing(this, "Starting"), type);
        } catch (IllegalStateException e) {
            Log.w(Engine.TAG, "Android didn't allow staying connected in the background");
            stopping = true;
            stopSelf();
            return;
        }
        runner = new Thread(new Runnable() {
            @Override
            public void run() {
                keepRunning();
            }
        }, "engine");
        runner.start();
        watchNetwork();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return stopping ? START_NOT_STICKY : START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        stopping = true;
        if (network != null) {
            getSystemService(ConnectivityManager.class).unregisterNetworkCallback(network);
        }
        Process p = process;
        if (p != null) {
            p.destroy();
        }
        if (runner != null) {
            runner.interrupt();
        }
        Engine.stopped();
        super.onDestroy();
    }

    /** Starts the engine, follows its updates, and starts it again if it ever stops. */
    private void keepRunning() {
        long wait = 1000;
        while (!stopping) {
            long began = System.currentTimeMillis();
            try {
                process = Engine.start(this);
                if (stopping) {
                    process.destroy();
                    return;
                }
                follow();
            } catch (Exception e) {
                Log.e(Engine.TAG, "The engine stopped: " + e.getMessage());
            }
            Process p = process;
            if (p != null) {
                p.destroy();
            }
            Engine.stopped();
            if (stopping) {
                return;
            }
            status("Restarting");
            wait = System.currentTimeMillis() - began > 60000 ? 1000 : Math.min(wait * 2, 60000);
            try {
                Thread.sleep(wait);
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    /** Reads updates until the engine goes away. */
    private void follow() throws IOException, JSONException {
        while (!stopping && process.isAlive()) {
            HttpURLConnection c = Engine.open("GET", "/api/events");
            try (BufferedReader in = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
                for (String line; !stopping && (line = in.readLine()) != null; ) {
                    handle(new JSONObject(line));
                }
            } catch (IOException e) {
                Log.w(Engine.TAG, "Updates paused: " + e.getMessage());
            } finally {
                c.disconnect();
            }
            try {
                Thread.sleep(500);
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    private void handle(JSONObject event) throws JSONException {
        switch (event.optString("type")) {
            case "alert":
                Alerts.message(this, event.getJSONObject("data"));
                break;
            case "read":
                Alerts.clear(this, event.getString("data"));
                break;
            case "state":
                JSONObject state = event.getJSONObject("data");
                boolean signedIn = !state.optString("mode").isEmpty();
                if (signedIn != wasSignedIn(this)) {
                    getSharedPreferences("app", MODE_PRIVATE).edit().putBoolean("signedIn", signedIn).apply();
                    if (!signedIn) {
                        Alerts.clearAll(this);
                    }
                }
                status(describe(state.getJSONObject("status").optString("code")));
                break;
            default:
                break;
        }
    }

    private static String describe(String code) {
        switch (code) {
            case "connected":
                return "Connected";
            case "phone_offline":
                return "Google Messages isn't responding";
            case "offline":
            case "error":
                return "No connection";
            case "inactive":
                return "Messages is open on another device";
            case "expired":
                return "Open OneInbox to sign in again";
            case "signed_out":
                return "Not signed in";
            default:
                return "Connecting";
        }
    }

    private synchronized void status(String text) {
        if (!text.equals(shown)) {
            shown = text;
            getSystemService(NotificationManager.class).notify(ONGOING_ID, Alerts.ongoing(this, text));
        }
    }

    /** Tells the engine when the phone moves between Wi-Fi and mobile data. */
    private void watchNetwork() {
        network = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onLinkPropertiesChanged(Network n, LinkProperties props) {
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            Engine.post("/api/network", new JSONObject().put("dns", new JSONArray(Engine.dnsServers(EngineService.this))));
                            Engine.post("/api/wake", new JSONObject());
                        } catch (IOException | JSONException e) {
                            Log.d(Engine.TAG, "Network change not passed on: " + e.getMessage());
                        }
                    }
                }, "network").start();
            }
        };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(network);
    }
}
