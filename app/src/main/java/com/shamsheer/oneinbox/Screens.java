package com.shamsheer.oneinbox;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;

/** Layout details shared by both screens. */
final class Screens {
    /** Hears how much room the status bar and navigation bar take, in dp. */
    interface Room {
        void changed(int top, int bottom);
    }

    private Screens() {}

    /** Keeps content clear of the status bar, navigation bar, camera cut-out and keyboard. */
    static void fit(Activity activity, View root) {
        clearBars(activity);
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                android.graphics.Insets in = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(in.left, in.top, in.right, in.bottom);
                return WindowInsets.CONSUMED;
            }
        });
    }

    /** Lets content run behind the bars and reports their size, so the content can leave room itself. */
    static void fill(Activity activity, View root, Room room) {
        clearBars(activity);
        float density = activity.getResources().getDisplayMetrics().density;
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
                boolean typing = keyboard > bars.bottom;
                v.setPadding(bars.left, 0, bars.right, typing ? keyboard : 0);
                room.changed(Math.round(bars.top / density), typing ? 0 : Math.round(bars.bottom / density));
                return WindowInsets.CONSUMED;
            }
        });
    }

    private static void clearBars(Activity activity) {
        Window w = activity.getWindow();
        w.setDecorFitsSystemWindows(false);
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        w.setStatusBarContrastEnforced(false);
        w.setNavigationBarContrastEnforced(false);
    }

    static void dark(Activity activity, View root, boolean dark) {
        root.setBackgroundColor(dark ? 0xFF17171A : 0xFFFCFCFF);
        WindowInsetsController c = activity.getWindow().getInsetsController();
        if (c != null) {
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            c.setSystemBarsAppearance(dark ? 0 : light, light);
        }
    }

    /** Whether the phone itself is in dark mode. */
    static boolean night(Configuration now) {
        return (now.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /** The look to start in, before the settings have loaded, so a dark screen never flashes white. */
    static boolean startDark(Context context) {
        boolean night = night(context.getResources().getConfiguration());
        SharedPreferences saved = context.getSharedPreferences("look", Context.MODE_PRIVATE);
        return saved.getBoolean("own", false) ? saved.getBoolean("dark", night) : night;
    }

    static void rememberDark(Context context, boolean dark) {
        boolean night = night(context.getResources().getConfiguration());
        context.getSharedPreferences("look", Context.MODE_PRIVATE).edit().putBoolean("own", dark != night).putBoolean("dark", dark).apply();
    }
}
