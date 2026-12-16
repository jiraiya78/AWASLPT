package io.github.jiraiya78.awasalert;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Loud camera alert. While it sounds, other audio (music, radio apps) is turned down
 * and the media volume is raised to the app's alert volume, then both are put back.
 */
@CapacitorPlugin(name = "AlertSound")
public class AlertSoundPlugin extends Plugin {

    private static final int RATE = 44100;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable release = this::release;
    private final AudioAttributes attributes = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build();

    private AudioManager audio;
    private AudioTrack track;
    private AudioFocusRequest focusRequest;
    private boolean focused = false;
    private int savedVolume = -1; // media volume before we raised it
    private int raisedVolume = -1;

    @Override
    public void load() {
        audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }

    @PluginMethod
    public void play(PluginCall call) {
        float volume = call.getFloat("volume", 1f);
        handler.post(() -> {
            try {
                boost(volume, 1200);
                beep();
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not play the alert");
            }
        });
    }

    @PluginMethod
    public void boost(PluginCall call) {
        float volume = call.getFloat("volume", 1f);
        int ms = call.getInt("ms", 2500);
        handler.post(() -> {
            boost(volume, ms);
            call.resolve();
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        handler.post(() -> {
            if (track != null) track.pause();
            release();
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        release();
        if (track != null) track.release();
        track = null;
    }

    /** Duck other audio and raise the media volume for the next {@code ms} milliseconds. */
    private void boost(float volume, int ms) {
        if (!focused) {
            if (Build.VERSION.SDK_INT >= 26) {
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attributes)
                    .build();
                audio.requestAudioFocus(focusRequest);
            } else {
                audio.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
            }
            focused = true;
        }
        try {
            int current = audio.getStreamVolume(AudioManager.STREAM_MUSIC);
            int target = Math.round(audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC) * Math.min(1f, volume));
            if (target > current) {
                if (savedVolume < 0) savedVolume = current;
                audio.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0);
                raisedVolume = audio.getStreamVolume(AudioManager.STREAM_MUSIC);
            }
        } catch (SecurityException ignored) {
            // Do Not Disturb can block volume changes: beep at the current volume
        }
        handler.removeCallbacks(release);
        handler.postDelayed(release, ms);
    }

    private void release() {
        handler.removeCallbacks(release);
        if (savedVolume >= 0) {
            try {
                // Leave it alone if the driver changed the volume meanwhile
                if (audio.getStreamVolume(AudioManager.STREAM_MUSIC) == raisedVolume) {
                    audio.setStreamVolume(AudioManager.STREAM_MUSIC, savedVolume, 0);
                }
            } catch (SecurityException ignored) {
                // Do Not Disturb
            }
            savedVolume = -1;
        }
        if (!focused) return;
        if (Build.VERSION.SDK_INT >= 26) audio.abandonAudioFocusRequest(focusRequest);
        else audio.abandonAudioFocus(null);
        focused = false;
    }

    private void beep() {
        if (track == null) {
            short[] pcm = pulses();
            track = new AudioTrack(
                attributes,
                new AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build(),
                pcm.length * 2,
                AudioTrack.MODE_STATIC,
                AudioManager.AUDIO_SESSION_ID_GENERATE
            );
            track.write(pcm, 0, pcm.length);
        } else {
            track.stop();
            track.reloadStaticData();
        }
        track.play();
    }

    /** Three clipped pulses (1800 / 2400 / 1800 Hz): as loud as a short tone can be. */
    private static short[] pulses() {
        double[] freqs = { 1800, 2400, 1800 };
        int on = RATE * 22 / 100;
        int step = RATE * 30 / 100;
        int fade = RATE / 200;
        short[] pcm = new short[step * freqs.length];
        for (int p = 0; p < freqs.length; p++) {
            for (int i = 0; i < on; i++) {
                double edge = Math.min(1.0, Math.min(i, on - i) / (double) fade);
                double wave = Math.tanh(4 * Math.sin(2 * Math.PI * freqs[p] * i / RATE));
                pcm[p * step + i] = (short) (wave * edge * 32000);
            }
        }
        return pcm;
    }
}
