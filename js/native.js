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
const Geo = plugin("Geolocation");
const Mini = plugin("MiniWindow"); // our own plugin: android/app/src/main/java/.../MiniWindowPlugin.java
const Alert = plugin("AlertSound"); // our own plugin: .../AlertSoundPlugin.java
const BgLoc = plugin("BackgroundLocation"); // our own plugin: .../BackgroundLocationPlugin.java

/** What happened with GPS, for the help sheet (so problems can be reported). */
export const nativeDiag = {
  plugins: isNative ? ["BackgroundGeolocation", "Geolocation", "TextToSpeech", "App", "LocalNotifications", "MiniWindow", "AlertSound", "BackgroundLocation"]
    .filter((n) => Cap?.isPluginAvailable?.(n)) : [],
  permission: "unknown",
  watcher: "not started",
  fixes: 0,
  gaps: [], // times when location updates stopped / the watcher was restarted
  lastError: isNative && !Cap?.registerPlugin ? "Capacitor core not loaded (build problem)" : "",
};

function classifyPermission(s) {
  if (s?.location === "granted") return "granted";
  if (s?.coarseLocation === "granted") return "approximate"; // Android 12+: precise location switched off
  if (s?.location === "denied") return "denied";
  return "prompt";
}

function classifyError(err) {
  const msg = err?.message || String(err || "");
  if (/not enabled|disabled|services/i.test(msg)) return { state: "services-off", detail: msg };
  return { state: "error", detail: msg };
}

/**
 * Location permission + phone Location switch.
 * @returns {Promise<{state:"granted"|"approximate"|"denied"|"prompt"|"services-off"|"error"|"unsupported", detail?:string}>}
 */
export async function locationStatus() {
  if (!Geo) return { state: "unsupported" };
  try {
    const res = { state: classifyPermission(await Geo.checkPermissions()) };
    nativeDiag.permission = res.state;
    return res;
  } catch (err) {
    const res = classifyError(err);
    nativeDiag.permission = res.state;
    return res;
  }
}

/** Show Android's location permission dialog (if it can still be shown). */
export async function requestLocation() {
  if (!Geo) return { state: "unsupported" };
  try {
    const res = { state: classifyPermission(await Geo.requestPermissions({ permissions: ["location"] })) };
    nativeDiag.permission = res.state;
    return res;
  } catch (err) {
    const res = classifyError(err);
    nativeDiag.permission = res.state;
    return res;
  }
}

/** "Allow all the time" location: needed so alerts keep coming with the screen off or another app in front. */
export async function backgroundLocationGranted() {
  if (!BgLoc) return true;
  try {
    return !!(await BgLoc.check()).granted;
  } catch {
    return true; // unknown: don't nag
  }
}

/** Android 10: system dialog. Android 11+: opens the app's location page in Settings. */
export async function requestBackgroundLocation() {
  if (!BgLoc) return true;
  try {
    return !!(await BgLoc.request()).granted;
  } catch (err) {
    nativeDiag.lastError = `background location: ${err?.message || err}`;
    return false;
  }
}

/** One-shot position (used when the background watcher stays silent). */
export async function nativeCurrentPosition() {
  const p = await Geo.getCurrentPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 });
  return {
    lat: p.coords.latitude,
    lng: p.coords.longitude,
    t: p.timestamp || Date.now(),
    accuracy: p.coords.accuracy,
    heading: typeof p.coords.heading === "number" ? p.coords.heading : null,
    speed: typeof p.coords.speed === "number" ? p.coords.speed : null,
  };
}

/** Installed version, e.g. {version: "1.2.15", build: 15}; null if unknown. */
export async function nativeAppInfo() {
  try {
    const info = await AppP?.getInfo();
    return info ? { version: info.version, build: Number(info.build) } : null;
  } catch {
    return null;
  }
}

/** Called when the app comes back to the front (e.g. after the user changed settings). */
export function onAppResume(cb) {
  AppP?.addListener?.("resume", cb);
}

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
        nativeDiag.lastError = `${err.code || ""} ${err.message || ""}`.trim();
        onError(err);
        return;
      }
      if (!loc) return;
      nativeDiag.fixes += 1;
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

/** Opens this app's page in Android Settings (permissions live there). */
export function openNativeSettings() {
  BgGeo?.openSettings().catch(() => {});
}

/** Loud alert beep: turns other audio down and raises media volume while it plays. */
export function nativeBeep(volume01 = 1) {
  if (!Alert) return false;
  Alert.play({ volume: volume01 }).catch((err) => console.warn("Beep failed", err));
  return true;
}

/** Same ducking and volume raise, for the spoken prompt. */
export function nativeBoost(volume01, ms) {
  Alert?.boost({ volume: volume01, ms }).catch(() => {});
}

export function nativeBeepStop() {
  Alert?.stop().catch(() => {});
}

/** System text-to-speech (volume is handled by nativeBoost). */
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

/* ---------- Floating window (Android Picture-in-Picture) ---------- */

/** Shrink the app into a floating window over other apps. @returns {Promise<boolean>} */
export async function enterMiniWindow() {
  if (!Mini) return false;
  try {
    const r = await Mini.enter();
    return r?.entered !== false;
  } catch (err) {
    nativeDiag.lastError = `floating window: ${err?.message || err}`;
    return false;
  }
}

/** Float automatically when the user presses Home / switches apps. */
export function setAutoMiniWindow(enabled) {
  Mini?.setAutoEnter({ enabled }).catch(() => {});
}

export function onMiniWindowChange(cb) {
  Mini?.addListener("change", (d) => cb(!!d?.active));
}
