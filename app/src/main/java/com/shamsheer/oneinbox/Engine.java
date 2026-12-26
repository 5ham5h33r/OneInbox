package com.shamsheer.oneinbox;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/** Runs the engine program and talks to it over this phone's own loopback address. */
final class Engine {
    static final String TAG = "OneInbox";

    interface Listener {
        /** Called on the main thread each time the engine is ready, including after a restart. */
        void onReady(String address);
    }

    /** Where to find a running engine. */
    static final class Link {
        final String address;
        final String token;

        Link(String address, String token) {
            this.address = address;
            this.token = token;
        }
    }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final List<Listener> LISTENERS = new CopyOnWriteArrayList<>();
    private static volatile Link link;

    private Engine() {}

    static Link link() {
        return link;
    }

    static void listen(Listener l) {
        LISTENERS.add(l);
        Link now = link;
        if (now != null) {
            l.onReady(now.address);
        }
    }

    static void unlisten(Listener l) {
        LISTENERS.remove(l);
    }

    /** Starts the program and waits until it is ready. The caller owns the process. */
    static Process start(Context context) throws Exception {
        link = null;
        File program = new File(context.getApplicationInfo().nativeLibraryDir, "libengine.so");
        if (!program.exists()) {
            throw new IOException("the engine isn't in this build for this phone's processor");
        }
        byte[] random = new byte[32];
        new SecureRandom().nextBytes(random);
        String token = Base64.encodeToString(random, Base64.NO_WRAP | Base64.URL_SAFE | Base64.NO_PADDING);
        JSONObject config = new JSONObject()
                .put("dir", new File(context.getNoBackupFilesDir(), "engine").getAbsolutePath())
                .put("key", Base64.encodeToString(KeyVault.dataKey(context), Base64.NO_WRAP))
                .put("token", token)
                .put("dns", new JSONArray(dnsServers(context)));

        ProcessBuilder builder = new ProcessBuilder(program.getAbsolutePath());
        builder.environment().put("SSL_CERT_DIR", "/apex/com.android.conscrypt/cacerts:/system/etc/security/cacerts");
        builder.environment().put("TMPDIR", context.getCacheDir().getAbsolutePath());
        Process process = builder.start();
        try {
            copyLog(process.getErrorStream());
            OutputStream in = process.getOutputStream();
            in.write((config + "\n").getBytes(StandardCharsets.UTF_8));
            in.flush(); // stays open: the engine stops when it closes
            BufferedReader out = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8));
            String ready = out.readLine();
            if (ready == null || !ready.startsWith("READY ")) {
                throw new IOException("the engine didn't start");
            }
            Link started = new Link("http://127.0.0.1:" + Integer.parseInt(ready.substring(6).trim()), token);
            link = started;
            MAIN.post(new Runnable() {
                @Override
                public void run() {
                    for (Listener l : LISTENERS) {
                        l.onReady(started.address);
                    }
                }
            });
            return process;
        } catch (Exception e) {
            process.destroy();
            throw e;
        }
    }

    static void stopped() {
        link = null;
    }

    private static void copyLog(InputStream from) {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try (BufferedReader r = new BufferedReader(new InputStreamReader(from, StandardCharsets.UTF_8))) {
                    for (String line; (line = r.readLine()) != null; ) {
                        Log.i(TAG, line);
                    }
                } catch (IOException ignored) {
                    // The engine has stopped.
                }
            }
        }, "engine-log");
        t.setDaemon(true);
        t.start();
    }

    static List<String> dnsServers(Context context) {
        List<String> out = new ArrayList<>();
        ConnectivityManager cm = context.getSystemService(ConnectivityManager.class);
        LinkProperties props = cm.getLinkProperties(cm.getActiveNetwork());
        if (props != null) {
            for (InetAddress a : props.getDnsServers()) {
                out.add(a.getHostAddress());
            }
        }
        if (out.isEmpty()) {
            out.add("8.8.8.8"); // offline right now; replaced as soon as there is a network
        }
        return out;
    }

    // ---- requests; never call these on the main thread ----

    static HttpURLConnection open(String method, String path) throws IOException {
        Link now = link;
        if (now == null) {
            throw new IOException("the engine isn't running");
        }
        HttpURLConnection c = (HttpURLConnection) new URL(now.address + path).openConnection();
        c.setRequestMethod(method);
        c.setRequestProperty("X-OneInbox-Token", now.token);
        c.setConnectTimeout(5000);
        c.setReadTimeout(75000);
        c.setUseCaches(false);
        return c;
    }

    static void post(String path, JSONObject body) throws IOException {
        byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
        send(path, "application/json", data);
    }

    static void send(String path, String type, byte[] data) throws IOException {
        HttpURLConnection c = open("POST", path);
        try {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", type);
            c.setFixedLengthStreamingMode(data.length);
            try (OutputStream out = c.getOutputStream()) {
                out.write(data);
            }
            int code = c.getResponseCode();
            if (code >= 300) {
                throw new IOException(reason(c, code));
            }
        } finally {
            c.disconnect();
        }
    }

    private static String reason(HttpURLConnection c, int code) {
        try (InputStream err = c.getErrorStream()) {
            if (err != null) {
                BufferedReader r = new BufferedReader(new InputStreamReader(err, StandardCharsets.UTF_8));
                String line = r.readLine();
                if (line != null) {
                    return new JSONObject(line).optString("error", "error " + code);
                }
            }
        } catch (IOException | JSONException ignored) {
            // Fall through to the plain code.
        }
        return "error " + code;
    }
}
