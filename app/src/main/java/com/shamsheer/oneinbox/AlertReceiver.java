package com.shamsheer.oneinbox;

import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;

import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** The Reply and Mark as read buttons on a notification. */
public final class AlertReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        Uri uri = intent.getData();
        String chat = uri == null ? null : uri.getLastPathSegment();
        if (chat == null) {
            return;
        }
        Bundle typed = RemoteInput.getResultsFromIntent(intent);
        CharSequence text = typed == null ? null : typed.getCharSequence("text");
        Context app = context.getApplicationContext();
        PendingResult wait = goAsync();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (Alerts.REPLY.equals(intent.getAction()) && text != null && text.length() > 0) {
                        reply(app, chat, text.toString());
                    } else if (Alerts.READ.equals(intent.getAction())) {
                        Engine.post("/api/chats/" + Uri.encode(chat) + "/read", new JSONObject());
                        Alerts.clear(app, chat);
                    }
                } catch (IOException e) {
                    Log.w(Engine.TAG, "Couldn't mark the chat as read: " + e.getMessage());
                } finally {
                    wait.finish();
                }
            }
        }, "alert-action").start();
    }

    private static void reply(Context app, String chat, String text) {
        try {
            String edge = "oneinbox-" + UUID.randomUUID();
            String body = field(edge, "tmpId", UUID.randomUUID().toString()) + field(edge, "text", text) + "--" + edge + "--\r\n";
            Engine.send("/api/chats/" + Uri.encode(chat) + "/send", "multipart/form-data; boundary=" + edge, body.getBytes(StandardCharsets.UTF_8));
            Alerts.replied(app, chat, text, null);
        } catch (IOException e) {
            Alerts.replied(app, chat, text, e.getMessage());
        }
    }

    private static String field(String edge, String name, String value) {
        return "--" + edge + "\r\nContent-Disposition: form-data; name=\"" + name + "\"\r\n\r\n" + value + "\r\n";
    }
}
