package io.github.jiraiya78.awasalert;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * "Allow all the time" location (ACCESS_BACKGROUND_LOCATION). Android 11+ shows no dialog for it:
 * the request opens the app's location page in Settings, where the user picks "Allow all the time".
 * Must be asked after normal location is granted.
 */
@CapacitorPlugin(
    name = "BackgroundLocation",
    permissions = {
        @Permission(strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }, alias = "background")
    }
)
public class BackgroundLocationPlugin extends Plugin {

    private boolean granted() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true; // before Android 10 there is no separate permission
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    private JSObject result() {
        JSObject r = new JSObject();
        r.put("granted", granted());
        return r;
    }

    @PluginMethod
    public void check(PluginCall call) {
        call.resolve(result());
    }

    @PluginMethod
    public void request(PluginCall call) {
        if (granted()) {
            call.resolve(result());
            return;
        }
        requestPermissionForAlias("background", call, "afterRequest");
    }

    @PermissionCallback
    private void afterRequest(PluginCall call) {
        call.resolve(result());
    }
}
