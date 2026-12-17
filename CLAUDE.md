# AWAS Alert — handoff notes

Speed-camera warning app for LPT1/LPT2: plain HTML/JS web app (GitHub Pages) plus a Capacitor Android app.
Repo: github.com/jiraiya78/AWASLPT. Pushing to `main` deploys Pages and builds the APK (release `android-latest`).

## Progress

### 2026-12-17 — v1.3.2

- Report: "GPS paused" in the floating window after minimizing, though the first APKs worked. Root cause **not found** (not reproduced). Added a watchdog in `startNativeTracking` (`js/app.js`): after 12 s without a fix it requests one-shot positions, after 40 s it restarts the watcher (at most every 90 s). Gaps are listed under "Details for support" (`nativeDiag.gaps`).
- Suspects since the first APK: PiP window, AlertSound plugin, v1.3.0 background-location permission, v1.3.1 light map. Read the gaps log from a phone to narrow it down.

### 2026-12-17 — v1.3.1

- Light map mode for slow phones / car head units: map and arrow update ~10×/s instead of 60, no zoom/fade animations, integer zoom steps, fewer tiles kept, canvas vectors, no backdrop blur, no looping marker animations, single cheap dark-tile filter. Default ON in the Android app and on weak devices (≤4 cores or ≤3 GB); Menu checkbox "Light map" (saved in localStorage `awas.lite`, reloads the page). Code: `LITE_MAP` in `js/app.js`, `#app.lite` rules at the end of `css/styles.css`.
- Verified in a browser (class applied, animations off, no console errors); **not** timed on a real low-end device.

### 2026-12-17 — v1.3.0

- Fix: the app never asked for "Allow all the time" location (only "while using"), so alerts could stop with the screen off or Waze in front. Now `ACCESS_BACKGROUND_LOCATION` is in the manifest and a new `BackgroundLocation` plugin (`BackgroundLocationPlugin.java`) requests it. Android 11+ sends the user to Settings, so a sheet explains the steps first (`askAllTheTime` in `js/app.js`): shown at the end of first-run onboarding, and once tracking starts for existing users; asked at most 3 times (meta `bgAsks`).
- **Not verified** on a phone (build not tested on device; Android 10 vs 11+ flow).

### 2026-12-16 — v1.2.0

- Android app checks for a newer build on start and resume (at most every 6 h): dialog when parked, short notice while driving; "Later" silences that build. Manual "Check for updates" button and version in Menu → About.
- Source of truth: "build N" in the `android-latest` release notes (`js/update.js`). Keep that wording in `android.yml`.
- Phones on build 14 or older must install this version by hand once.
- Verified in a browser with a simulated app plugin; **not verified** on a phone (App.getInfo, APK link opening the browser).

### 2026-12-16 — v1.1.0

- Next camera follows the direction of movement. A passed camera stays until 200 m past (alert sound stops once behind), then the next one shows. Logic in `js/ahead.js`.
- ‹ Prev / Next › buttons scroll cameras in driving order; "Back to live" or 12 s returns. A new alert takes the screen back.
- Louder alert: full-scale three-pulse beep. Android: new `AlertSound` plugin ducks other audio and raises media volume to the slider value during the beep and voice, then restores it. Saved volume is reset to 100% once (unless muted).
- Verified: Node simulation of passing in both directions (with and without route); browser with fake GPS fixes (pass, switch, prev/next).
- CI build 14 (Android app 1.1.14) compiled and published; Pages deployed.
- **Not verified:** loudness and the Android alert sound on a phone or car.
- Known limits: FM radio from the car's own head unit cannot be ducked by the phone. If the app is killed mid-beep, media volume stays raised.

## Todo

- [ ] Test light map on the car Android (smoothness; turn off in Menu if too choppy)
- [ ] Road test v1.3.0 "Allow all the time" prompt on a phone
- [x] Android CI build for v1.1.0
- [ ] Road test on a phone: loudness over music (Bluetooth and phone speaker), passing a camera, U-turn
- [x] Direction-aware next camera, 200 m switch
- [x] Prev / Next camera buttons
- [x] Louder alert

## Structure

```
index.html, css/styles.css   UI
js/app.js                    main app: map, HUD, alerts, demo, menu
js/update.js                 Android update check
js/ahead.js                  which camera is next (direction, passed cameras)
js/geo.js, js/routing.js     distance / bearing / OSRM routes
js/audio.js                  alert beep and voice
js/native.js                 Capacitor bridge (Android)
js/pip.js                    floating mini window
js/storage.js                IndexedDB and built-in camera list
js/offline.js, sw.js         offline cache (bump cache name and ?v= when files change)
js/search.js, js/ui.js       place search, sheets and toasts
android/                     Capacitor Android project (MiniWindowPlugin, AlertSoundPlugin, BackgroundLocationPlugin)
scripts/build-web.mjs        copies web files to www/
tools/km-to-gps/             converts highway KM posts to coordinates
```
