package com.shamsheer.oneinbox;

import android.Manifest;
import android.content.ContentResolver;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.ContactsContract;
import android.provider.Telephony;
import android.telephony.PhoneNumberUtils;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Reads Android's SMS provider. Only settings and read markers belong to OneInbox. */
final class SmsStore {
    static final Uri SMS = Telephony.Sms.CONTENT_URI;
    private static final String[] FIELDS = {
            "_id", "thread_id", "address", "body", "date", "type", "read", "sub_id", "status"
    };
    private static final String VISIBLE = "type IN (1,2,4,5,6) AND address IS NOT NULL";
    private static final String ORDER = "date DESC, _id DESC";
    private static final Pattern TRAI = Pattern.compile("^[A-Z0-9]{2}-[A-Z0-9 _.&]{1,15}-([PSTG])$");
    private static final Pattern DESTINATION = Pattern.compile("^\\+?[0-9]{3,15}$");
    private static final int PAGE_SIZE = 60;

    private static SmsStore instance;
    private final Context context;
    private final ContentResolver resolver;
    private final SharedPreferences prefs;
    private final Map<String, String> drafts = new ConcurrentHashMap<>();
    volatile String activeChat = "";

    private SmsStore(Context context) {
        this.context = context.getApplicationContext();
        resolver = context.getContentResolver();
        prefs = context.getSharedPreferences("sms", Context.MODE_PRIVATE);
    }

    static synchronized SmsStore from(Context context) {
        if (instance == null) {
            instance = new SmsStore(context);
        }
        return instance;
    }

    boolean has(String permission) {
        return context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    Object request(String method, Uri uri, JSONObject data) throws JSONException {
        List<String> parts = uri.getPathSegments();
        if ("GET".equals(method) && "/api/sms/snapshot".equals(uri.getPath())) {
            return snapshot();
        }
        if ("POST".equals(method) && "/api/active".equals(uri.getPath())) {
            activeChat = data.optString("chatId");
            return null;
        }
        if ("PUT".equals(method) && "/api/settings".equals(uri.getPath())) {
            prefs.edit().putString("settings", data.toString()).apply();
            return null;
        }
        if (!has(Manifest.permission.READ_SMS)) {
            throw new IllegalStateException("Allow SMS access in Android settings");
        }
        if ("GET".equals(method) && "/api/contacts".equals(uri.getPath())) {
            return new JSONArray(contacts().values());
        }
        if ("POST".equals(method) && "/api/chats".equals(uri.getPath())) {
            JSONArray numbers = data.getJSONArray("numbers");
            if (numbers.length() != 1) {
                throw new IllegalArgumentException("Enter one recipient for SMS");
            }
            return new JSONObject().put("id", newChat(numbers.getString(0), data.optString("sim")));
        }
        if (parts.size() == 4 && "api".equals(parts.get(0)) && "chats".equals(parts.get(1))) {
            ChatKey key = ChatKey.parse(parts.get(2));
            String action = parts.get(3);
            if ("GET".equals(method) && "messages".equals(action)) {
                return messages(key, uri.getQueryParameter("cursor"));
            }
            if ("POST".equals(method) && "read".equals(action)) {
                markRead(key);
                return null;
            }
            if ("POST".equals(method) && "send".equals(action)) {
                return send(key, data.optString("text"), data.optString("sim"));
            }
        }
        throw new IllegalArgumentException("This action isn't available for SMS");
    }

    JSONObject settings() throws JSONException {
        JSONObject initial = new JSONObject()
                .put("hidePromos", true).put("mutePromos", true)
                .put("theme", "system").put("textSize", 100)
                .put("swipeRight", "read").put("swipeLeft", "mute")
                .put("muted", new JSONObject()).put("categories", new JSONArray()).put("looks", new JSONObject());
        JSONObject saved = new JSONObject(prefs.getString("settings", "{}"));
        for (java.util.Iterator<String> keys = saved.keys(); keys.hasNext(); ) {
            String key = keys.next();
            if (initial.has(key)) {
                initial.put(key, saved.get(key));
            }
        }
        return initial;
    }

    private JSONObject snapshot() throws JSONException {
        boolean allowed = has(Manifest.permission.READ_SMS);
        JSONObject settings = settings();
        Map<Integer, SubscriptionInfo> active = subscriptions();
        return new JSONObject()
                .put("state", new JSONObject().put("mode", allowed ? "sms" : "")
                        .put("account", "SMS on this phone").put("canSend", has(Manifest.permission.SEND_SMS))
                        .put("status", new JSONObject().put("code", allowed ? "connected" : "permission"))
                        .put("pairing", new JSONObject()).put("sims", simList(active)).put("settings", settings))
                .put("chats", allowed ? chats(settings, active) : new JSONArray());
    }

    private JSONArray chats(JSONObject settings, Map<Integer, SubscriptionInfo> active) throws JSONException {
        Map<String, JSONObject> names = contacts();
        Map<String, JSONObject> chats = new LinkedHashMap<>();
        try (Cursor rows = query(VISIBLE, null, ORDER)) {
            while (rows.moveToNext()) {
                ChatKey key = ChatKey.from(rows);
                String id = key.toString();
                JSONObject chat = chats.get(id);
                if (chat == null) {
                    String address = rows.getString(2);
                    chat = chat(key, address, settings, names)
                            .put("preview", string(rows, 3)).put("previewFromMe", rows.getInt(5) != 1)
                            .put("time", rows.getLong(4)).put("lastMessageId", rows.getString(0))
                            .put("simLabel", simLabel(active, key.sub));
                    chats.put(id, chat);
                    drafts.remove(id);
                }
                if (rows.getInt(5) == 1 && rows.getInt(6) == 0 && rows.getLong(0) > readMarker(id)) {
                    chat.put("unread", true);
                }
            }
        }
        for (Map.Entry<String, String> draft : drafts.entrySet()) {
            if (!chats.containsKey(draft.getKey())) {
                ChatKey key = ChatKey.parse(draft.getKey());
                chats.put(draft.getKey(), chat(key, draft.getValue(), settings, names)
                        .put("simLabel", simLabel(active, key.sub)));
            }
        }
        return new JSONArray(chats.values());
    }

    private JSONObject chat(ChatKey key, String address, JSONObject options, Map<String, JSONObject> names) throws JSONException {
        JSONObject name = names.get(normalized(address));
        String display = name == null ? address : name.optString("name", address);
        String id = key.toString();
        JSONObject muted = options.optJSONObject("muted");
        return new JSONObject().put("id", id).put("name", display).put("address", address)
                .put("protocol", "sms").put("category", category(address)).put("simId", key.simId())
                .put("preview", "").put("previewFromMe", false).put("time", 0).put("unread", false)
                .put("readOnly", !canReply(address)).put("muted", muted != null && muted.optBoolean(id))
                .put("people", new JSONArray().put(new JSONObject().put("name", display).put("number", address)));
    }

    private JSONObject messages(ChatKey key, String cursor) throws JSONException {
        String where = VISIBLE + " AND " + key.where();
        List<String> args = new ArrayList<>(key.args());
        if (cursor != null && !cursor.isEmpty()) {
            String[] values = cursor.split(":", -1);
            if (values.length != 2) {
                throw new IllegalArgumentException("Invalid message page");
            }
            where += " AND (date < ? OR (date = ? AND _id < ?))";
            args.add(Long.toString(Long.parseLong(values[0])));
            args.add(args.get(args.size() - 1));
            args.add(Long.toString(Long.parseLong(values[1])));
        }
        List<JSONObject> page = new ArrayList<>();
        String next = "";
        try (Cursor rows = query(where, args.toArray(new String[0]), ORDER)) {
            while (page.size() < PAGE_SIZE && rows.moveToNext()) {
                int type = rows.getInt(5);
                String status;
                switch (type) {
                    case 1: status = "received"; break;
                    case 2: status = rows.getInt(8) == 0 ? "delivered" : "sent"; break;
                    case 5: status = "failed"; break;
                    default: status = "sending";
                }
                page.add(new JSONObject().put("id", rows.getString(0)).put("chatId", key.toString())
                        .put("time", rows.getLong(4)).put("fromMe", type != 1).put("text", string(rows, 3))
                        .put("sender", rows.getString(2)).put("protocol", "sms").put("status", status)
                        .put("simId", key.simId()).put("media", new JSONArray()).put("reactions", new JSONArray()));
                next = rows.getLong(4) + ":" + rows.getLong(0);
            }
            if (!rows.moveToNext()) {
                next = "";
            }
        }
        Collections.reverse(page);
        return new JSONObject().put("messages", new JSONArray(page)).put("cursor", next);
    }

    synchronized void markRead(ChatKey key) {
        try (Cursor rows = query("type = 1 AND " + key.where(), key.args().toArray(new String[0]), "_id DESC")) {
            if (rows.moveToFirst() && rows.getLong(0) > readMarker(key.toString())) {
                prefs.edit().putLong("read:" + key, rows.getLong(0)).apply();
            }
        }
        SmsReceiver.clear(context, key.toString());
    }

    private long readMarker(String chat) {
        return prefs.getLong("read:" + chat, 0);
    }

    boolean shouldAlert(ChatKey key, String address) throws JSONException {
        JSONObject settings = settings();
        JSONObject muted = settings.optJSONObject("muted");
        return !key.toString().equals(activeChat)
                && !(muted != null && muted.optBoolean(key.toString()))
                && !(settings.optBoolean("mutePromos") && "P".equals(category(address)));
    }

    ChatKey incoming(String address, String body, int sub) {
        String alternate = address;
        // The default SMS app can add or remove the international prefix marker before saving.
        if (address.matches("\\+?[0-9]{7,15}")) {
            alternate = address.startsWith("+") ? address.substring(1) : "+" + address;
        }
        try (Cursor rows = query("type = 1 AND address IN (?, ?)", new String[]{address, alternate}, "_id DESC")) {
            for (int i = 0; i < 8 && rows.moveToNext(); i++) {
                ChatKey key = ChatKey.from(rows);
                if (System.currentTimeMillis() - rows.getLong(4) > 120000) {
                    break;
                }
                if ((sub < 0 || key.sub == sub) && string(rows, 3).equals(body)) {
                    return key;
                }
            }
        }
        return null;
    }

    private Cursor query(String where, String[] args, String sort) {
        Cursor results = resolver.query(SMS, FIELDS, where, args, sort);
        if (results == null) {
            throw new IllegalStateException("Android couldn't open the SMS inbox");
        }
        return results;
    }

    private String newChat(String recipient, String preferred) {
        String address = checkedNumber(recipient);
        Map<Integer, SubscriptionInfo> active = subscriptions();
        int sub = preferred.isEmpty() ? defaultSub(active) : Integer.parseInt(preferred);
        if (!preferred.isEmpty() && !active.containsKey(sub)) {
            throw new IllegalArgumentException("That SIM is inactive");
        }
        ChatKey key = new ChatKey(Telephony.Threads.getOrCreateThreadId(context, address), address, sub);
        drafts.putIfAbsent(key.toString(), address);
        return key.toString();
    }

    JSONObject send(ChatKey key, String text, String requestedSim) throws JSONException {
        if (!has(Manifest.permission.SEND_SMS)) {
            throw new IllegalStateException("Allow sending SMS in Android settings");
        }
        if (text.trim().isEmpty()) {
            throw new IllegalArgumentException("Type an SMS first");
        }
        Map<Integer, SubscriptionInfo> active = subscriptions();
        int sub = requestedSim.isEmpty() ? key.sub : Integer.parseInt(requestedSim);
        if (sub < 0) {
            sub = defaultSub(active);
        }
        if (sub < 0) {
            throw new IllegalStateException("Choose a SIM for this SMS");
        }
        if (!active.isEmpty() && !active.containsKey(sub)) {
            throw new IllegalStateException("Select an active SIM");
        }
        String address = checkedNumber(addressFor(key));
        long thread = key.thread > 0 ? key.thread : Telephony.Threads.getOrCreateThreadId(context, address);
        ChatKey target = new ChatKey(thread, address, sub);
        SmsReceiver.send(context, target, address, text);
        drafts.putIfAbsent(target.toString(), address);
        return new JSONObject().put("chatId", target.toString());
    }

    private String addressFor(ChatKey key) {
        String draft = drafts.get(key.toString());
        if (draft != null) {
            return draft;
        }
        try (Cursor rows = query(VISIBLE + " AND " + key.where(), key.args().toArray(new String[0]), ORDER)) {
            if (rows.moveToFirst()) {
                return rows.getString(2);
            }
        }
        throw new IllegalArgumentException("That SMS conversation no longer exists");
    }

    private Map<Integer, SubscriptionInfo> subscriptions() {
        Map<Integer, SubscriptionInfo> out = new LinkedHashMap<>();
        if (has(Manifest.permission.READ_PHONE_STATE)) {
            SubscriptionManager manager = context.getSystemService(SubscriptionManager.class);
            List<SubscriptionInfo> current;
            try {
                current = manager == null ? null : manager.getActiveSubscriptionInfoList();
            } catch (SecurityException denied) {
                return out;
            }
            if (current != null) {
                current.stream().sorted(java.util.Comparator.comparingInt(SubscriptionInfo::getSimSlotIndex))
                        .forEach(sim -> out.put(sim.getSubscriptionId(), sim));
            }
        }
        return out;
    }

    private static int defaultSub(Map<Integer, SubscriptionInfo> active) {
        int systemDefault = SubscriptionManager.getDefaultSmsSubscriptionId();
        if (SubscriptionManager.isUsableSubscriptionId(systemDefault)
                && (active.isEmpty() || active.containsKey(systemDefault))) {
            return systemDefault;
        }
        return active.size() == 1 ? active.keySet().iterator().next() : -1;
    }

    private JSONArray simList(Map<Integer, SubscriptionInfo> active) throws JSONException {
        JSONArray out = new JSONArray();
        for (SubscriptionInfo sim : active.values()) {
            out.put(new JSONObject().put("id", Integer.toString(sim.getSubscriptionId()))
                    .put("slot", sim.getSimSlotIndex() + 1)
                    .put("carrier", simLabel(active, sim.getSubscriptionId())).put("number", "").put("rcs", false));
        }
        return out;
    }

    private static String simLabel(Map<Integer, SubscriptionInfo> active, int id) {
        SubscriptionInfo sim = active.get(id);
        if (sim == null) {
            return "";
        }
        String prefix = "SIM " + (sim.getSimSlotIndex() + 1);
        CharSequence carrier = sim.getCarrierName();
        return carrier == null || carrier.length() == 0 ? prefix : prefix + " / " + carrier;
    }

    private Map<String, JSONObject> contacts() throws JSONException {
        Map<String, JSONObject> out = new LinkedHashMap<>();
        if (!has(Manifest.permission.READ_CONTACTS)) {
            return out;
        }
        String[] fields = {"display_name", "data1", "data4"};
        try (Cursor rows = resolver.query(ContactsContract.CommonDataKinds.Phone.CONTENT_URI, fields, null, null, "display_name")) {
            if (rows == null) {
                return out;
            }
            while (rows.moveToNext()) {
                String number = string(rows, 1);
                String name = string(rows, 0);
                if (canReply(number) && !name.isEmpty()) {
                    JSONObject person = new JSONObject().put("name", name).put("number", number);
                    out.putIfAbsent(normalized(number), person);
                    String international = string(rows, 2);
                    if (!international.isEmpty()) {
                        out.putIfAbsent(normalized(international), person);
                    }
                }
            }
        }
        return out;
    }

    static String category(String address) {
        String clean = address.replace('\u2010', '-').replace('\u2011', '-').replace('\u2013', '-')
                .replace('\u00a0', ' ').replace("\u200e", "").replace("\u202a", "").replace("\u202c", "")
                .trim().toUpperCase(Locale.ROOT);
        Matcher matcher = TRAI.matcher(clean);
        if (matcher.matches()) {
            return matcher.group(1);
        }
        return normalized(clean).matches("\\+?[0-9]{7,15}") ? "personal" : "business";
    }

    static boolean canReply(String address) {
        return DESTINATION.matcher(normalized(address)).matches();
    }

    private static String checkedNumber(String input) {
        String number = normalized(input);
        if (!DESTINATION.matcher(number).matches()) {
            throw new IllegalArgumentException("Enter a valid SMS phone number");
        }
        return number;
    }

    private static String normalized(String address) {
        return PhoneNumberUtils.convertKeypadLettersToDigits(address).equals(address)
                ? PhoneNumberUtils.stripSeparators(address) : address.trim();
    }

    private static String string(Cursor row, int field) {
        String value = row.getString(field);
        return value == null ? "" : value;
    }

    static final class ChatKey {
        final long thread;
        final String address;
        final int sub;

        ChatKey(long thread, String address, int sub) {
            this.thread = thread;
            this.address = address;
            this.sub = Math.max(-1, sub);
        }

        static ChatKey from(Cursor row) {
            return new ChatKey(row.getLong(1), row.getString(2), row.isNull(7) ? -1 : row.getInt(7));
        }

        static ChatKey parse(String id) {
            int sep = id.lastIndexOf(':');
            if (sep < 2) {
                throw new IllegalArgumentException("Invalid SMS chat");
            }
            int sim = Integer.parseInt(id.substring(sep + 1));
            String first = id.substring(1, sep);
            if (id.charAt(0) == 't') {
                return new ChatKey(Long.parseLong(first), "", sim);
            }
            if (id.charAt(0) == 'a') {
                return new ChatKey(0, new String(Base64.decode(first, Base64.URL_SAFE), StandardCharsets.UTF_8), sim);
            }
            throw new IllegalArgumentException("Invalid SMS chat");
        }

        String simId() {
            return sub < 0 ? "" : Integer.toString(sub);
        }

        String where() {
            return (thread > 0 ? "thread_id = ?" : "(thread_id <= 0 OR thread_id IS NULL) AND address = ?")
                    + (sub < 0 ? " AND (sub_id IS NULL OR sub_id < 0)" : " AND sub_id = ?");
        }

        List<String> args() {
            List<String> args = new ArrayList<>();
            args.add(thread > 0 ? Long.toString(thread) : address);
            if (sub >= 0) {
                args.add(Integer.toString(sub));
            }
            return args;
        }

        @Override
        public String toString() {
            String key = thread > 0 ? "t" + thread : "a" + Base64.encodeToString(
                    address.getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            return key + ":" + sub;
        }
    }
}
