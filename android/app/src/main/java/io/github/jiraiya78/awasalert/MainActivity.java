package io.github.jiraiya78.awasalert;

import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(MiniWindowPlugin.class);
        registerPlugin(AlertSoundPlugin.class);
        registerPlugin(BackgroundLocationPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    /** Android 8–11: float when the user presses Home (12+ uses setAutoEnterEnabled). */
    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (Build.VERSION.SDK_INT < 31 && MiniWindowPlugin.autoEnter && MiniWindowPlugin.supported(this)) {
            try {
                enterPictureInPictureMode(MiniWindowPlugin.params());
            } catch (Exception ignored) {
                // PiP turned off for this app
            }
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        if (MiniWindowPlugin.instance != null) MiniWindowPlugin.instance.notifyChange(isInPictureInPictureMode);
    }
}
