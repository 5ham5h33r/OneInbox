package com.shamsheer.oneinbox;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Telephony;
import android.telephony.SmsManager;
import android.telephony.SmsMessage;
import android.util.Log;

import org.json.JSONException;

import java.util.ArrayList;
import java.util.UUID;

/** Android wakes this receiver for new SMS, including while the inbox is closed. */
public final class SmsReceiver extends BroadcastReceiver {
    private static final String CHANNEL = "sms";
    private static final int MESSAGE_ID = 1;
    private static final String REPLY = "com.shamsheer.oneinbox.sms.REPLY";
    private static final String READ = "com.shamsheer.oneinbox.sms.READ";
    private static final String SENT = "com.shamsheer.oneinbox.sms.SENT";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) {
            return;
        }
        SmsMessage[] parts = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (parts == null || parts.length == 0 || parts[0] == null) {
            return;
        }
        String sender = parts[0].getDisplayOriginatingAddress();
        if (sender == null || sender.isEmpty()) {
            return;
        }
        StringBuilder text = new StringBuilder();
        for (SmsMessage part : parts) {
            if (part != null && part.getDisplayMessageBody() != null) {
                text.append(part.getDisplayMessageBody());
            }
        }
        int sub = intent.getIntExtra("subscription", -1);
        Context app = context.getApplicationContext();
        PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                SmsStore store = SmsStore.from(app);
                if (!store.has(Manifest.permission.READ_SMS)) {
                    return;
                }
                // Android's default SMS app owns the provider insert, which can finish after this broadcast.
                SmsStore.ChatKey chat = null;
                String body = text.toString();
                for (int i = 0; i < 24 && chat == null; i++) {
                    chat = store.incoming(sender, body, sub);
                    if (chat == null) {
                        Thread.sleep(275);
                    }
                }
                if (chat == null) {
                    Log.d("OneInboxSMS", "The incoming SMS has no matching provider row yet");
                } else if (store.shouldAlert(chat, sender)) {
                    show(app, chat.toString(), sender, body);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (JSONException | RuntimeException e) {
                Log.w("OneInboxSMS", "Couldn't show an incoming SMS alert: " + e.getClass().getSimpleName());
            } finally {
                pending.finish();
            }
        }, "incoming-sms").start();
    }

    static void send(Context context, SmsStore.ChatKey chat, String address, String text) {
        SmsManager manager = Build.VERSION.SDK_INT >= 31
                ? context.getSystemService(SmsManager.class).createForSubscriptionId(chat.sub)
                : SmsManager.getSmsManagerForSubscriptionId(chat.sub);
        ArrayList<String> parts = manager.divideMessage(text);
        String attempt = UUID.randomUUID().toString();
        ArrayList<PendingIntent> receipts = new ArrayList<>();
        for (int i = 0; i < parts.size(); i++) {
            Intent result = new Intent(context, Action.class).setAction(SENT)
                    .setData(chatUri(chat.toString()).buildUpon().appendQueryParameter("attempt", attempt)
                            .appendQueryParameter("part", Integer.toString(i)).build());
            receipts.add(PendingIntent.getBroadcast(context, 0, result, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT));
        }
        if (parts.size() == 1) {
            manager.sendTextMessage(address, null, text, receipts.get(0), null);
        } else {
            manager.sendMultipartTextMessage(address, null, parts, receipts, null);
        }
    }

    static Uri chatUri(String id) {
        return new Uri.Builder().scheme("oneinbox-sms").authority("chat").appendPath(id).build();
    }

    private static PendingIntent open(Context context, String id) {
        return PendingIntent.getActivity(context, 0, new Intent(context, SmsActivity.class).setData(chatUri(id)),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent action(Context context, String id, String action, int flags) {
        return PendingIntent.getBroadcast(context, 0, new Intent(context, Action.class).setAction(action).setData(chatUri(id)),
                PendingIntent.FLAG_UPDATE_CURRENT | flags);
    }

    private static Notification.Builder notification(Context context, String id) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "OneInbox SMS messages", NotificationManager.IMPORTANCE_HIGH));
        return new Notification.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_alert)
                .setContentIntent(open(context, id)).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE);
    }

    private static void show(Context context, String id, String sender, String text) {
        Person from = new Person.Builder().setName(sender).build();
        Notification.MessagingStyle style = new Notification.MessagingStyle(new Person.Builder().setName("You").build())
                .addMessage(text, System.currentTimeMillis(), from);
        Notification.Builder notification = notification(context, id).setStyle(style).setCategory(Notification.CATEGORY_MESSAGE);
        if (SmsStore.canReply(sender) && SmsStore.from(context).has(Manifest.permission.SEND_SMS)) {
            notification.addAction(new Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_alert), "Reply",
                    action(context, id, REPLY, PendingIntent.FLAG_MUTABLE))
                    .addRemoteInput(new RemoteInput.Builder("text").setLabel("Reply").build())
                    .setSemanticAction(Notification.Action.SEMANTIC_ACTION_REPLY).build());
        }
        notification.addAction(new Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_alert), "Mark as read",
                action(context, id, READ, PendingIntent.FLAG_IMMUTABLE))
                .setSemanticAction(Notification.Action.SEMANTIC_ACTION_MARK_AS_READ).build());
        context.getSystemService(NotificationManager.class).notify(id, MESSAGE_ID, notification.build());
    }

    static void clear(Context context, String id) {
        context.getSystemService(NotificationManager.class).cancel(id, MESSAGE_ID);
    }

    public static final class Action extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            Uri data = intent.getData();
            if (data == null || data.getLastPathSegment() == null) {
                return;
            }
            String id = data.getLastPathSegment();
            if (SENT.equals(intent.getAction())) {
                if (getResultCode() != Activity.RESULT_OK) {
                    failed(context, id, "The phone could not send all of this SMS");
                }
                return;
            }
            Bundle input = RemoteInput.getResultsFromIntent(intent);
            CharSequence reply = input == null ? null : input.getCharSequence("text");
            Context app = context.getApplicationContext();
            PendingResult pending = goAsync();
            new Thread(() -> {
                try {
                    SmsStore store = SmsStore.from(app);
                    SmsStore.ChatKey key = SmsStore.ChatKey.parse(id);
                    if (REPLY.equals(intent.getAction()) && reply != null && !reply.toString().trim().isEmpty()) {
                        store.send(key, reply.toString(), "");
                    }
                    if (READ.equals(intent.getAction()) || REPLY.equals(intent.getAction())) {
                        store.markRead(key);
                    }
                } catch (JSONException | RuntimeException e) {
                    if (REPLY.equals(intent.getAction())) {
                        failed(app, id, "Open the conversation to check SMS access and your SIM");
                    }
                } finally {
                    pending.finish();
                }
            }, "sms-notification-action").start();
        }

        private static void failed(Context context, String id, String text) {
            Notification failure = notification(context, id).setContentTitle("SMS could not be sent")
                    .setContentText(text).setOnlyAlertOnce(true).build();
            context.getSystemService(NotificationManager.class).notify(id, MESSAGE_ID, failure);
        }
    }
}
