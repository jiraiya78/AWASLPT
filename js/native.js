/**
 * Android app (Capacitor) bridge. In the browser every export is a harmless no-op,
 * so the same code runs on GitHub Pages and inside the APK.
 *
 * Why native: Chrome stops GPS for web pages that are not on screen. The app instead
 * uses a foreground location service (with an "AWAS Alert is running" notification),
 * so alerts keep coming while Waze / Google Maps is full screen or the phone is locked.
 */

const Cap = window.Capacitor;
export const isNative = !!Cap?.isNativePlatform?.();

const plugin = (name) => (isNative && Cap.registerPlugin ? Cap.registerPlugin(name) : null);
const BgGeo = plugin("BackgroundGeolocation");
const Tts = plugin("TextToSpeech");
const AppP = plugin("App");
const Notes = plugin("LocalNotifications");

/**
 * Start background-capable GPS.
 * @param {(fix:{lat:number,lng:number,t:number,accuracy:number,heading:number|null,speed:number|null})=>void} onFix
 * @param {(err:{code?:string,message?:string})=>void} onError
 * @returns {Promise<string|null>} watcher id
 */
export async function startNativeWatch(onFix, onError) {
  if (!BgGeo) return null;
  return BgGeo.addWatcher(
    {
      backgroundTitle: "AWAS Alert is running",
      backgroundMessage: "Watching for speed cameras. Tap to open.",
      requestPermissions: true,
      stale: false,
      distanceFilter: 0,
    },
    (loc, err) => {
      if (err) {
        onError(err);
        return;
      }
      if (!loc) return;
      onFix({
        lat: loc.latitude,
        lng: loc.longitude,
        t: loc.time || Date.now(),
        accuracy: loc.accuracy,
        heading: typeof loc.bearing === "number" && !Number.isNaN(loc.bearing) ? loc.bearing : null,
        speed: typeof loc.speed === "number" && !Number.isNaN(loc.speed) ? loc.speed : null,
      });
    }
  );
}

export function stopNativeWatch(id) {
  if (BgGeo && id) BgGeo.removeWatcher({ id }).catch(() => {});
}

export function openNativeSettings() {
  BgGeo?.openSettings().catch(() => {});
}

/** System text-to-speech; does not take audio focus, so it plays over music and nav voice. */
export function nativeSpeak(text, volume01 = 1) {
  if (!Tts) return false;
  Tts.speak({
    text,
    lang: "en-US",
    rate: 1.0,
    pitch: 1.0,
    volume: Math.max(0, Math.min(1, volume01)),
    queueStrategy: 1, // add to queue, don't cut off a previous prompt
  }).catch((err) => console.warn("TTS failed", err));
  return true;
}

export function nativeStopSpeaking() {
  Tts?.stop().catch(() => {});
}

/** Send the app to the background (Android); the location service keeps running. */
export function nativeMinimize() {
  if (!AppP?.minimizeApp) return false;
  AppP.minimizeApp().catch(() => {});
  return true;
}

export async function nativeNotifyPermission() {
  if (!Notes) return "unsupported";
  try {
    const res = await Notes.requestPermissions();
    return res.display;
  } catch {
    return "denied";
  }
}

let noteId = 1;
export function nativeNotify(title, body) {
  if (!Notes) return;
  Notes.schedule({
    notifications: [{ id: noteId++, title, body, autoCancel: true }],
  }).catch(() => {});
}
