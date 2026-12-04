package io.github.jiraiya78.awasalert;

import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Rational;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Floating "mini window": Android Picture-in-Picture for the whole app, so AWAS Alert
 * stays visible as a small tile over Waze / Google Maps. The web page draws a compact
 * dashboard while it is in this mode (see js/pip.js showMiniOverlay).
 */
@CapacitorPlugin(name = "MiniWindow")
public class MiniWindowPlugin extends Plugin {

    static MiniWindowPlugin instance;
    /** Float automatically when the user leaves the app (Home / switching apps). */
    static boolean autoEnter = false;

    @Override
    public void load() {
        instance = this;
    }

    static boolean supported(Activity activity) {
        return activity != null
            && activity.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    static PictureInPictureParams params() {
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder()
            .setAspectRatio(new Rational(16, 9));
        if (Build.VERSION.SDK_INT >= 31) {
            b.setAutoEnterEnabled(autoEnter);
            b.setSeamlessResizeEnabled(false);
        }
        return b.build();
    }

    @PluginMethod
    public void isSupported(PluginCall call) {
        JSObject r = new JSObject();
        r.put("supported", supported(getActivity()));
        call.resolve(r);
    }

    @PluginMethod
    public void enter(PluginCall call) {
        Activity activity = getActivity();
        if (!supported(activity)) {
            call.reject("Picture-in-picture is not supported on this phone");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                boolean ok = activity.enterPictureInPictureMode(params());
                JSObject r = new JSObject();
                r.put("entered", ok);
                call.resolve(r);
            } catch (Exception e) {
                // e.g. the user turned off "Picture-in-picture" for this app in Settings
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not open the floating window");
            }
        });
    }

    @PluginMethod
    public void setAutoEnter(PluginCall call) {
        autoEnter = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Activity activity = getActivity();
        activity.runOnUiThread(() -> {
            try {
                if (supported(activity)) activity.setPictureInPictureParams(params());
            } catch (Exception ignored) {
                // PiP disabled for the app: nothing to update
            }
            call.resolve();
        });
    }

    void notifyChange(boolean active) {
        JSObject d = new JSObject();
        d.put("active", active);
        notifyListeners("change", d, true);
    }
}
