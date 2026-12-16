# AWAS Alert — handoff notes

Speed-camera warning app for LPT1/LPT2: plain HTML/JS web app (GitHub Pages) plus a Capacitor Android app.
Repo: github.com/jiraiya78/AWASLPT. Pushing to `main` deploys Pages and builds the APK (release `android-latest`).

## Progress

### 2026-12-16 — v1.1.0

- Next camera follows the direction of movement. A passed camera stays until 200 m past (alert sound stops once behind), then the next one shows. Logic in `js/ahead.js`.
- ‹ Prev / Next › buttons scroll cameras in driving order; "Back to live" or 12 s returns. A new alert takes the screen back.
- Louder alert: full-scale three-pulse beep. Android: new `AlertSound` plugin ducks other audio and raises media volume to the slider value during the beep and voice, then restores it. Saved volume is reset to 100% once (unless muted).
- Verified: Node simulation of passing in both directions (with and without route); browser with fake GPS fixes (pass, switch, prev/next).
- **Not verified:** `AlertSoundPlugin.java` has not been compiled (no Android SDK on this PC; CI compiles it). Loudness not tested on a phone or car.
- Known limits: FM radio from the car's own head unit cannot be ducked by the phone. If the app is killed mid-beep, media volume stays raised.

## Todo

- [ ] Check the Android CI build for v1.1.0
- [ ] Road test on a phone: loudness over music (Bluetooth and phone speaker), passing a camera, U-turn
- [x] Direction-aware next camera, 200 m switch
- [x] Prev / Next camera buttons
- [x] Louder alert

## Structure

```
index.html, css/styles.css   UI
js/app.js                    main app: map, HUD, alerts, demo, menu
js/ahead.js                  which camera is next (direction, passed cameras)
js/geo.js, js/routing.js     distance / bearing / OSRM routes
js/audio.js                  alert beep and voice
js/native.js                 Capacitor bridge (Android)
js/pip.js                    floating mini window
js/storage.js                IndexedDB and built-in camera list
js/offline.js, sw.js         offline cache (bump cache name and ?v= when files change)
js/search.js, js/ui.js       place search, sheets and toasts
android/                     Capacitor Android project (MiniWindowPlugin, AlertSoundPlugin)
scripts/build-web.mjs        copies web files to www/
tools/km-to-gps/             converts highway KM posts to coordinates
```
