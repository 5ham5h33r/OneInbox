package com.shamsheer.oneinbox;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.app.RemoteInput;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.net.Uri;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Message notifications, with reply and mark-as-read buttons. */
final class Alerts {
    static final String MESSAGES = "messages";
    static final String CONNECTION = "connection";
    static final int MESSAGE_ID = 2;
    static final String REPLY = "com.shamsheer.oneinbox.REPLY";
    static final String READ = "com.shamsheer.oneinbox.READ";

    private static final int KEEP = 8;

    private static final class Line {
        final String sender;
        final String text;
        final long time;

        Line(String sender, String text, long time) {
            this.sender = sender;
            this.text = text;
            this.time = time;
        }
    }

    private static final Map<String, List<Line>> LINES = new HashMap<>();
    private static final Map<String, JSONObject> LAST = new HashMap<>();

    private Alerts() {}

    static void createChannels(Context context) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        NotificationChannel messages = new NotificationChannel(MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH);
        messages.setDescription("New messages from the chats you haven't muted");
        NotificationChannel connection = new NotificationChannel(CONNECTION, "Connection", NotificationManager.IMPORTANCE_MIN);
        connection.setDescription("Keeps OneInbox connected to Google Messages");
        connection.setShowBadge(false);
        nm.createNotificationChannel(messages);
        nm.createNotificationChannel(connection);
    }

    /** The quiet notification Android requires while OneInbox stays connected. */
    static Notification ongoing(Context context, String text) {
        return new Notification.Builder(context, CONNECTION)
                .setSmallIcon(R.drawable.ic_alert)
                .setContentTitle("OneInbox")
                .setContentText(text)
                .setContentIntent(openApp(context, null))
                .setOngoing(true)
                .setShowWhen(false)
                .build();
    }

    static synchronized void message(Context context, JSONObject alert) {
        String chat = alert.optString("chatId");
        List<Line> lines = linesOf(chat);
        String sender = alert.optString("sender");
        lines.add(new Line(sender.isEmpty() ? alert.optString("title") : sender, alert.optString("text"), alert.optLong("time")));
        LAST.put(chat, alert);
        show(context, chat, false);
    }

    /** Adds your own reply to the notification, or explains why it wasn't sent. */
    static synchronized void replied(Context context, String chat, String text, String problem) {
        List<Line> lines = linesOf(chat);
        lines.add(new Line(null, problem == null ? text : "Not sent: " + text + " (" + problem + ")", System.currentTimeMillis()));
        if (LAST.containsKey(chat)) {
            show(context, chat, true);
        } else {
            clear(context, chat); // the app was restarted, so there is nothing left to update
        }
    }

    private static List<Line> linesOf(String chat) {
        List<Line> lines = LINES.get(chat);
        if (lines == null) {
            lines = new ArrayList<>();
            LINES.put(chat, lines);
        }
        return lines;
    }

    static synchronized void clear(Context context, String chat) {
        LINES.remove(chat);
        LAST.remove(chat);
        context.getSystemService(NotificationManager.class).cancel(chat, MESSAGE_ID);
    }

    static synchronized void clearAll(Context context) {
        for (String chat : new ArrayList<>(LINES.keySet())) {
            clear(context, chat);
        }
    }

    private static void show(Context context, String chat, boolean quiet) {
        JSONObject last = LAST.get(chat);
        List<Line> lines = LINES.get(chat);
        while (lines.size() > KEEP) {
            lines.remove(0);
        }
        Notification.MessagingStyle style = new Notification.MessagingStyle(new Person.Builder().setName("You").build());
        boolean group = last.optBoolean("group");
        style.setGroupConversation(group);
        if (group) {
            style.setConversationTitle(last.optString("title"));
        }
        for (Line l : lines) {
            Person from = l.sender == null ? null : new Person.Builder().setName(l.sender).setKey(chat + "/" + l.sender).build();
            style.addMessage(new Notification.MessagingStyle.Message(l.text, l.time, from));
        }
        Notification.Builder b = new Notification.Builder(context, MESSAGES)
                .setSmallIcon(R.drawable.ic_alert)
                .setStyle(style)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentIntent(openApp(context, chat))
                .setAutoCancel(true)
                .setOnlyAlertOnce(quiet)
                .setWhen(lines.get(lines.size() - 1).time)
                .setShowWhen(true);
        String sim = last.optString("sim");
        if (!sim.isEmpty()) {
            b.setSubText(sim);
        }
        if (last.optBoolean("canReply")) {
            // Mutable only so Android can add the text you type.
            PendingIntent reply = PendingIntent.getBroadcast(context, 0, act(context, REPLY, chat), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
            b.addAction(new Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_alert), "Reply", reply)
                    .addRemoteInput(new RemoteInput.Builder("text").setLabel("Reply").build())
                    .setSemanticAction(Notification.Action.SEMANTIC_ACTION_REPLY)
                    .setAllowGeneratedReplies(true)
                    .build());
        }
        PendingIntent read = PendingIntent.getBroadcast(context, 0, act(context, READ, chat), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        b.addAction(new Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_alert), "Mark as read", read)
                .setSemanticAction(Notification.Action.SEMANTIC_ACTION_MARK_AS_READ)
                .build());
        context.getSystemService(NotificationManager.class).notify(chat, MESSAGE_ID, b.build());
    }

    private static Intent act(Context context, String action, String chat) {
        return new Intent(context, AlertReceiver.class).setAction(action).setData(chatUri(chat));
    }

    /** The address keeps each chat's buttons separate from the others. */
    static Uri chatUri(String chat) {
        return new Uri.Builder().scheme("oneinbox").authority("chat").appendPath(chat).build();
    }

    static PendingIntent openApp(Context context, String chat) {
        Intent i = new Intent(context, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (chat != null) {
            i.setData(chatUri(chat));
        }
        return PendingIntent.getActivity(context, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
