package com.shamsheer.oneinbox;

import android.app.Activity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;

/** Layout details shared by both screens. */
final class Screens {
    private Screens() {}

    /** Keeps content clear of the status bar, navigation bar, camera cut-out and keyboard. */
    static void fit(Activity activity, View root) {
        activity.getWindow().setDecorFitsSystemWindows(false);
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                android.graphics.Insets in = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(in.left, in.top, in.right, in.bottom);
                return WindowInsets.CONSUMED;
            }
        });
    }

    static void dark(Activity activity, View root, boolean dark) {
        int back = dark ? 0xFF0E161C : 0xFFFFFFFF;
        root.setBackgroundColor(back);
        WindowInsetsController c = activity.getWindow().getInsetsController();
        if (c != null) {
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            c.setSystemBarsAppearance(dark ? 0 : light, light);
        }
    }
}
