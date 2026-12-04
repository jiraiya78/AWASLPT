# AWAS Alert (prototype)

A simple **static** web app — like a lightweight Maps/Waze HUD — that warns when you approach user-marked AWAS (traffic camera) GPS points.

**Hostable on GitHub Pages** (no backend, no build step).

## Features

- Free map: [Leaflet](https://leafletjs.com/) + [OpenStreetMap](https://www.openstreetmap.org/) tiles
- Add AWAS cameras with **Menu → Cameras → Add on map**, or long-press the map (saved in **IndexedDB** on the device). Tap a camera to rename it or set its speed limit; removals can be undone
- First-run welcome guide (safety, location permission, sound check, using it with Waze); replay it from Menu → About
- **Minimize** (map button or Menu → Drive): shrinks the app into a floating Picture-in-Picture tile (speed, limit, next camera, red when alerting) so it keeps running over Waze / Google Maps. Alert chirps and voice play over music and nav voice instead of stopping them. Optional system notification per camera when the app isn't in front. Without PiP support, the app explains split screen instead
- Menu split into Drive / Cameras / Offline / About tabs
- **Track** mode: live GPS, estimated speed from `GeolocationCoordinates.speed` or successive fixes
- Alert within configurable radius (default **1 km**): banner + soft beep
- Driving HUD: big distance to next cam, ETA, speed vs. limit sign (turns red when over), 4-step approach meter, "N cameras ahead" on route
- Alert: banner stays on top of other panels, red screen-edge glow, highlighted camera + line, one-tap mute
- Route picker bottom sheet: time, distance and **AWAS camera count** per route
- Status pill (GPS / weak / blocked / offline / demo), auto dark map at night (Map style in menu)
- Cameras may carry an optional `limit` (km/h); otherwise a configurable default (110) is shown as "est."
- **Demo** mode: simulated drive toward a sample camera (KL area samples included)
- **Offline route cache**: pick start/end, download map tiles into Cache Storage; cameras stay local
- Export / import cameras as JSON
- Service worker caches the app shell for weak/no signal stretches

> Personal awareness prototype only. Do not use the phone while driving. Camera positions are user-supplied samples — not an official AWAS database.

## Android app

Chrome stops GPS for web pages that are not on screen, so the web version can't keep
alerting while Waze or Google Maps is full screen. The Android app wraps the same web
files with [Capacitor](https://capacitorjs.com/) and adds:

- a foreground location service ("AWAS Alert is running" notification) that keeps
  tracking with another app in front or the screen off;
- spoken alerts through Android text-to-speech, which play over music and the
  navigation voice instead of stopping them, plus a notification per camera;
- **Minimize** sends the app to the background (the service keeps running).

The web version shows **Download Android app** (Menu → About, Menu → Drive and the
"Use it with Waze" guide step). It links to the `android-latest` GitHub release.

**Builds:** `.github/workflows/android.yml` builds the APK on every push that changes
the app. On `main` it replaces `awas-alert.apk` in the `android-latest` release; on
other branches the APK is only kept as a workflow artifact.

**Signing:** to let new versions install over old ones, add these repository
secrets (Settings → Secrets and variables → Actions): `ANDROID_KEYSTORE_BASE64`
(the `.jks` file, base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
`ANDROID_KEY_PASSWORD`. Without them the workflow builds a debug-signed APK, which
must be uninstalled before each update.

**Local build** (needs Android Studio with its SDK):

```bash
npm install
npm run sync          # copy web files into android/
npx cap open android  # build / run from Android Studio
```

## Try locally

Any static server works. Examples:

```bash
# Python
python -m http.server 8080

# Node
npx --yes serve .
```

Open `http://localhost:8080`. On a phone, use **HTTPS** (or localhost) so GPS works.

## Deploy to GitHub Pages (`*.github.io`)

1. Create a GitHub repo and push this project (e.g. `AWASAlert`).
2. **Settings → Pages → Build and deployment**
   - Source: **Deploy from a branch**
   - Branch: `main` (or `master`), folder: **/ (root)**
3. Wait a minute, then open:
   - Project site: `https://<user>.github.io/AWASAlert/`
   - Or rename the repo to `<user>.github.io` for a root site.

Paths in the app are relative (`./`), so both root and project Pages URLs work.

Optional: enable the workflow in `.github/workflows/pages.yml` if you prefer Actions-based Pages.

### Phone tip

Add to Home Screen (PWA manifest included). Allow location when using **Track**. Use **Demo** to test alerts without driving.

### Offline tip

1. Open the menu → enable **Route pick mode**
2. Tap map for start, then end
3. Tap **Cache route offline** (needs network once)
4. Cameras are already on-device; cached tiles serve when OSM is unreachable

## Limits (prototype)

- Straight-line corridor cache (not full turn-by-turn routing)
- OSM public tiles: fine for demos; heavy production use needs your own tile provider
- Phones pause GPS for web apps that are fully hidden: use Minimize (Picture-in-Picture) or split screen to keep alerts running behind another app
- Speed is an estimate; not a certified speedometer

## License

Prototype code is free to use and adapt. Map data © OpenStreetMap contributors.
