import {
  distanceMeters,
  formatDistance,
  formatEta,
  formatSpeed,
  estimateSpeed,
  nearestCamera,
  destinationPoint,
  bearingDegrees,
} from "./geo.js";
import {
  loadCameras,
  saveCameras,
  setMeta,
  getMeta,
  uid,
  LPT_CAMERAS,
  CAMERA_SEED_VERSION,
} from "./storage.js";
import {
  registerServiceWorker,
  cacheRouteTiles,
  TILE_URL,
} from "./offline.js";
import {
  fetchRoutes,
  straightRoute,
  distanceToPolyline,
  nearestPolylineIndex,
  advanceAlongPolyline,
  nextTurnFromSteps,
  routeHeadingDegrees,
  progressAlongPolyline,
} from "./routing.js";
import { createTracker, pickNextCamera, travelSign } from "./ahead.js";
import { searchPlaces } from "./search.js";
import { latestBuild } from "./update.js";
import { showSheet, confirmSheet, infoSheet, toast, isSheetOpen } from "./ui.js";
import {
  startAlertLoop,
  stopAlertLoop,
  playAlertChirp,
  speak,
  warmUpSpeech,
} from "./audio.js";
import { miniSupported, prepareMini, enterMini, exitMini, isMiniActive, updateMini, showMiniOverlay } from "./pip.js";
import {
  isNative,
  startNativeWatch,
  stopNativeWatch,
  openNativeSettings,
  backgroundLocationGranted,
  requestBackgroundLocation,
  nativeMinimize,
  nativeNotify,
  nativeNotifyPermission,
  nativeStopSpeaking,
  nativeDiag,
  locationStatus,
  requestLocation,
  nativeCurrentPosition,
  onAppResume,
  enterMiniWindow,
  setAutoMiniWindow,
  onMiniWindowChange,
  nativeAppInfo,
} from "./native.js";

/** Latest Android app (built by GitHub Actions, see .github/workflows/android.yml). */
const APK_URL = "https://github.com/jiraiya78/AWASLPT/releases/download/android-latest/awas-alert.apk";
const isAndroidBrowser = !isNative && /Android/i.test(navigator.userAgent);
if (isNative) document.documentElement.classList.add("native");

const DEFAULT_ALERT_KM = 2;
const ROUTE_CAM_CORRIDOR_M = 800; // highway cams near LPT centerline
const OFF_ROUTE_M = 180; // derail threshold
const OFF_ROUTE_HITS = 3; // consecutive fixes before reroute
const REROUTE_COOLDOWN_MS = 25000;
const DEFAULT_DEMO_KMH = 90;
const DEFAULT_LIMIT_KMH = 110; // Malaysian expressway national limit
const ALERT_NOW_M = 250; // "now" segment of the approach meter

const el = {
  status: document.getElementById("statusLine"),
  nextDist: document.getElementById("nextDist"),
  nextEta: document.getElementById("nextEta"),
  speedVal: document.getElementById("speedVal"),
  nextCamName: document.getElementById("nextCamName"),
  nextEtaWrap: document.getElementById("nextEtaWrap"),
  approach: document.getElementById("approach"),
  speedBox: document.getElementById("speedBox"),
  limitSign: document.getElementById("limitSign"),
  limitVal: document.getElementById("limitVal"),
  statusPill: document.getElementById("statusPill"),
  app: document.getElementById("app"),
  topbar: document.getElementById("topbar"),
  hud: document.getElementById("hud"),
  btnCamsAhead: document.getElementById("btnCamsAhead"),
  camsAheadText: document.getElementById("camsAheadText"),
  camLabel: document.getElementById("camLabel"),
  btnCamPrev: document.getElementById("btnCamPrev"),
  btnCamNext: document.getElementById("btnCamNext"),
  btnCamLive: document.getElementById("btnCamLive"),
  defaultLimit: document.getElementById("defaultLimit"),
  mapTheme: document.getElementById("mapTheme"),
  routePickerDest: document.getElementById("routePickerDest"),
  routeCamSection: document.getElementById("routeCamSection"),
  addCamBar: document.getElementById("addCamBar"),
  tabs: [...document.querySelectorAll('#drawer [role="tab"]')],
  hint: document.getElementById("hintLine"),
  alertBanner: document.getElementById("alertBanner"),
  alertTitle: document.getElementById("alertTitle"),
  alertSub: document.getElementById("alertSub"),
  camList: document.getElementById("camList"),
  camCount: document.getElementById("camCount"),
  routeCamList: document.getElementById("routeCamList"),
  routeCamCount: document.getElementById("routeCamCount"),
  routeCamEmpty: document.getElementById("routeCamEmpty"),
  alertRadiusKm: document.getElementById("alertRadiusKm"),
  alertVolume: document.getElementById("alertVolume"),
  volumeLabel: document.getElementById("volumeLabel"),
  routeMode: document.getElementById("routeMode"),
  routeInfo: document.getElementById("routeInfo"),
  navInfo: document.getElementById("navInfo"),
  cacheProgress: document.getElementById("cacheProgress"),
  cacheBar: document.getElementById("cacheBar"),
  cacheStatus: document.getElementById("cacheStatus"),
  drawer: document.getElementById("drawer"),
  scrim: document.getElementById("drawerScrim"),
  btnDemo: document.getElementById("btnDemo"),
  btnDest: document.getElementById("btnDest"),
  btnRoutes: document.getElementById("btnRoutes"),
  btnFollow: document.getElementById("btnFollow"),
  btnMinimize: document.getElementById("btnMinimize"),
  btnHeading: document.getElementById("btnHeading"),
  headingFabLabel: document.getElementById("headingFabLabel"),
  btnInstallMenu: document.getElementById("btnInstallMenu"),
  installHint: document.getElementById("installHint"),
  btnCacheRoute: document.getElementById("btnCacheRoute"),
  routePicker: document.getElementById("routePicker"),
  routeOptions: document.getElementById("routeOptions"),
  btnConfirmRoute: document.getElementById("btnConfirmRoute"),
  searchPanel: document.getElementById("searchPanel"),
  searchForm: document.getElementById("searchForm"),
  searchInput: document.getElementById("searchInput"),
  searchResults: document.getElementById("searchResults"),
  recentBlock: document.getElementById("recentBlock"),
  recentList: document.getElementById("recentList"),
  demoSpeedBar: document.getElementById("demoSpeedBar"),
  demoSpeedLabel: document.getElementById("demoSpeedLabel"),
  turnCard: document.getElementById("turnCard"),
  turnDist: document.getElementById("turnDist"),
  turnText: document.getElementById("turnText"),
  turnIcon: document.getElementById("turnIcon"),
};

const state = {
  cameras: [],
  position: null,
  prevPosition: null,
  watchId: null,
  demoTimer: null,
  demoActive: false,
  tracking: false,
  follow: true,
  destMode: false,
  destination: null,
  routeAlternatives: [],
  selectedRoute: null,
  altRouteLayers: [],
  destMarker: null,
  navLine: null,
  routePoints: [],
  routeLine: null,
  alertRadiusM: DEFAULT_ALERT_KM * 1000,
  alertVolume: 1,
  course: null, // direction of movement (deg), held while stopped
  courseAnchor: null,
  tracker: createTracker(), // which cameras we have already passed
  liveCamId: null,
  browse: null, // { id, timer, liveAtStart } while scrolling through cameras
  alertSilenced: false,
  map: null,
  userMarker: null,
  camLayer: null,
  accuracyCircle: null,
  suppressFollowUntil: 0,
  deferredInstall: null,
  recentSearches: [],
  offRouteHits: 0,
  lastRerouteAt: 0,
  rerouting: false,
  trail: [], // recent GPS crumbs for reroute context
  demoSpeedKmh: DEFAULT_DEMO_KMH,
  demoPathIndex: 0,
  demoPath: null, // dedicated copy so demo keeps moving even if route object changes
  demoPos: null,
  wakeLock: null,
  targetZoom: null,
  lastZoomAt: 0,
  pendingRoute: null, // previewed but not confirmed
  heading: 0, // target travel direction deg clockwise from north
  displayHeading: 0, // smoothed travel direction
  mapUp: 0, // geographic direction currently at top of screen
  headingUp: false, // false = north-up, true = travel direction up
  rotateSupported: false,
  orientRaf: 0,
  lastOrientTs: 0,
  // Smooth follow: GPS/demo set targets; rAF lerps displayPos every frame
  targetPos: null, // { lat, lng, t }
  displayPos: null, // { lat, lng } rendered marker / map center
  targetSpeed: 0,
  pendingZoom: null,
  voiceCamId: null,
  voiceLevelsSaid: new Set(), // '100' | '50' | '25'
  defaultLimitKmh: DEFAULT_LIMIT_KMH,
  mapTheme: "auto",
  camMarkers: new Map(), // cam.id -> L.marker
  alertCamId: null,
  alertLine: null,
  gpsError: false,
  addingCam: false,
  drawerReturnFocus: null,
};

function normDeg(d) {
  return ((d % 360) + 360) % 360;
}

function angleDelta(from, to) {
  return ((to - from + 540) % 360) - 180;
}

/** leaflet-rotate: positive bearing rotates map clockwise; heading-up needs the negation. */
function applyMapBearing(travelUpDeg) {
  if (!state.rotateSupported || !state.map?.setBearing) return;
  try {
    state.map.setBearing(normDeg(-travelUpDeg));
  } catch {
    /* ignore */
  }
}

/** tone: ok | warn | err | demo | info */
function setStatus(text, tone = "info") {
  el.status.textContent = text;
  el.statusPill.dataset.tone = tone;
  el.statusPill.title = text;
}

/** Keep CSS vars in sync with the real top bar / HUD heights. */
function setupLayoutVars() {
  const root = document.documentElement;
  const sync = () => {
    root.style.setProperty("--top-h", `${Math.round(el.topbar.offsetHeight) - 6}px`);
    root.style.setProperty("--hud-h", `${Math.round(el.hud.offsetHeight)}px`);
  };
  sync();
  if ("ResizeObserver" in window) {
    const ro = new ResizeObserver(sync);
    ro.observe(el.topbar);
    ro.observe(el.hud);
  }
  window.addEventListener("resize", sync);
}

/** Visible map area (container px) between the top bar and the HUD. */
function visibleMapBox() {
  const size = state.map.getSize();
  const top = el.topbar.offsetHeight;
  const hudHidden = el.app.classList.contains("sheet-open");
  const bottom = hudHidden
    ? size.y
    : Math.max(top + 120, size.y - el.hud.offsetHeight - 16);
  return { width: size.x, height: size.y, top, bottom };
}

/** Where the car should sit on screen while following. */
function carScreenPoint() {
  const box = visibleMapBox();
  // Heading-up: car low so you see the road ahead. North-up: middle of visible area.
  const f = state.headingUp ? 0.74 : 0.5;
  return L.point(box.width / 2, box.top + (box.bottom - box.top) * f);
}

/** Map center that places latlng at the car screen point (rotation-aware). */
function followCenterFor(latlng) {
  const size = state.map.getSize();
  const carPt = state.map.latLngToContainerPoint(latlng);
  const want = carScreenPoint();
  const centerPt = L.point(size.x / 2, size.y / 2).add(carPt.subtract(want));
  return state.map.containerPointToLatLng(centerPt);
}

function fitPadding() {
  const box = visibleMapBox();
  return {
    paddingTopLeft: [40, box.top + 24],
    paddingBottomRight: [40, box.height - box.bottom + 24],
  };
}

const ICON = {
  headingUp:
    '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M12 3l6.5 16-6.5-3.8L5.5 19z"/></svg>',
};

function svg(paths) {
  return `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
}

const TURN_SVG = {
  straight: svg('<path d="M12 20V5M6 11l6-6 6 6"/>'),
  right: svg('<path d="M7 20v-6a4 4 0 0 1 4-4h8M15 6l4 4-4 4"/>'),
  uturn: svg('<path d="M16 20V10a4 4 0 0 0-8 0v6M4 13l4 4 4-4"/>'),
  roundabout: svg('<circle cx="12" cy="10" r="4"/><path d="M12 14v7M16 10h4M17 7l3 3-3 3"/>'),
  merge: svg('<path d="M8 20v-6l8-8M10 6h6v6"/>'),
  arrive: svg('<path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/>'),
};

function isDrawerOpen() {
  return el.drawer.classList.contains("open");
}

function openDrawer(open, tab) {
  const wasOpen = isDrawerOpen();
  if (tab) selectTab(tab);
  el.drawer.classList.toggle("open", open);
  el.drawer.setAttribute("aria-hidden", open ? "false" : "true");
  el.drawer.inert = !open;
  el.scrim.classList.toggle("hidden", !open);
  if (open && !wasOpen) {
    state.drawerReturnFocus = document.activeElement;
    setTimeout(() => {
      const t = el.tabs.find((x) => x.getAttribute("aria-selected") === "true");
      (t || document.getElementById("btnCloseDrawer")).focus({ preventScroll: true });
    }, 60);
  } else if (!open && wasOpen) {
    const back = state.drawerReturnFocus;
    state.drawerReturnFocus = null;
    if (back && document.contains(back)) back.focus?.({ preventScroll: true });
  }
}

function selectTab(name) {
  for (const t of el.tabs) {
    const on = t.id === `tab-${name}`;
    t.setAttribute("aria-selected", on ? "true" : "false");
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
  }
  el.drawer.scrollTop = 0;
  setMeta("drawerTab", name);
}

function setupTabs() {
  el.tabs.forEach((t, i) => {
    t.addEventListener("click", () => selectTab(t.id.replace("tab-", "")));
    t.addEventListener("keydown", (ev) => {
      let j = null;
      if (ev.key === "ArrowRight") j = (i + 1) % el.tabs.length;
      else if (ev.key === "ArrowLeft") j = (i - 1 + el.tabs.length) % el.tabs.length;
      else if (ev.key === "Home") j = 0;
      else if (ev.key === "End") j = el.tabs.length - 1;
      if (j == null) return;
      ev.preventDefault();
      selectTab(el.tabs[j].id.replace("tab-", ""));
      el.tabs[j].focus();
    });
  });
}

function camIcon() {
  return L.divIcon({
    className: "",
    html: '<div class="cam-marker">A</div>',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

/**
 * Arrow tip follows travel direction on screen.
 * mapUp = which geographic direction is currently at the top of the screen.
 * Heading-up synced → mapUp ≈ displayHeading → tip points straight up.
 */
function arrowScreenRotation() {
  return normDeg(state.displayHeading - state.mapUp);
}

function activeRoutePoints() {
  if (state.selectedRoute?.points?.length >= 2) return state.selectedRoute.points;
  if (state.demoPath?.length >= 2) return state.demoPath;
  if (state.routePoints?.length >= 2) return state.routePoints;
  return null;
}

function userIcon() {
  const rot = arrowScreenRotation();
  return L.divIcon({
    className: "user-marker-icon",
    html: `<div class="user-marker">
      <span class="user-pulse" aria-hidden="true"></span>
      <div class="user-arrow-wrap" style="transform:rotate(${rot}deg)">
        <svg class="user-nav" viewBox="0 0 72 72" aria-hidden="true">
          <defs>
            <linearGradient id="navFill" x1="36" y1="4" x2="36" y2="66" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#ffb020"/>
              <stop offset="100%" stop-color="#e07800"/>
            </linearGradient>
          </defs>
          <path class="nav-shadow" d="M36 6 L64 62 L36 48 L8 62 Z"/>
          <path class="nav-body" d="M36 4 L62 58 L36 44 L10 58 Z"/>
          <path class="nav-cut" d="M36 22 L48 50 L36 42 L24 50 Z"/>
        </svg>
      </div>
    </div>`,
    iconSize: [64, 64],
    iconAnchor: [32, 32],
  });
}

function syncArrowDom() {
  const root = state.userMarker?.getElement?.() || state.userMarker?._icon;
  const wrap = root?.querySelector?.(".user-arrow-wrap");
  if (wrap) {
    wrap.style.transform = `rotate(${arrowScreenRotation()}deg)`;
  }
}

function destIcon() {
  return L.divIcon({
    className: "",
    html: '<div class="dest-marker">D</div>',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

/** Light map: fewer redraws, no animations or blur. Default on in the Android app and on weak devices. */
const LITE_MAP = (() => {
  try {
    const v = localStorage.getItem("awas.lite");
    if (v != null) return v === "1";
  } catch {
    /* ignore */
  }
  return isNative || (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 3;
})();

function initMap() {
  el.app.classList.toggle("lite", LITE_MAP);
  state.rotateSupported = typeof L.Map.prototype.setBearing === "function";
  const mapOpts = {
    zoomControl: false,
    attributionControl: true,
    zoomSnap: LITE_MAP ? 1 : 0.25,
    zoomDelta: LITE_MAP ? 1 : 0.5,
  };
  if (LITE_MAP) {
    mapOpts.zoomAnimation = false;
    mapOpts.fadeAnimation = false;
    mapOpts.markerZoomAnimation = false;
    mapOpts.inertia = false;
    mapOpts.preferCanvas = true;
  }
  if (state.rotateSupported) {
    mapOpts.rotate = true;
    mapOpts.bearing = 0;
    mapOpts.touchRotate = false;
    mapOpts.rotateControl = false;
  }

  state.map = L.map("map", mapOpts).setView([4.2, 103.1], 8);

  L.tileLayer(TILE_URL, {
    maxZoom: 19,
    ...(LITE_MAP ? { updateWhenIdle: true, updateWhenZooming: false, keepBuffer: 1 } : {}),
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(state.map);

  state.camLayer = L.layerGroup().addTo(state.map);

  state.map.on("click", onMapClick);
  // Long-press (contextmenu on touch / right-click on desktop) → add camera here
  state.map.on("contextmenu", (e) => {
    if (state.destMode || el.routeMode.checked || isSheetOpen()) return;
    setAddCamMode(false);
    openCameraEditor(null, { lat: e.latlng.lat, lng: e.latlng.lng });
  });
  state.map.on("popupopen", (e) => {
    const btn = e.popup.getElement()?.querySelector("[data-edit-cam]");
    if (!btn) return;
    btn.addEventListener("click", () => {
      const cam = state.cameras.find((c) => c.id === btn.dataset.editCam);
      state.map.closePopup();
      if (cam) openCameraEditor(cam);
    });
  });
  state.map.on("dragstart", () => {
    if (Date.now() < state.suppressFollowUntil) return;
    setFollow(false);
  });
}

function setFollow(on, recenter = true) {
  state.follow = on;
  el.btnFollow.classList.toggle("active", on);
  el.btnFollow.setAttribute("aria-pressed", on ? "true" : "false");
  if (on && recenter && state.position) {
    state.suppressFollowUntil = Date.now() + 400;
    const zoom = zoomForSpeed(state.position.speed);
    state.targetZoom = zoom;
    state.pendingZoom = zoom;
    state.lastZoomAt = Date.now();
    state.displayPos = { lat: state.position.lat, lng: state.position.lng };
    state.targetPos = {
      lat: state.position.lat,
      lng: state.position.lng,
      t: Date.now(),
    };
    state.map.setView([state.position.lat, state.position.lng], zoom, {
      animate: false,
    });
    state.map.setView(followCenterFor([state.position.lat, state.position.lng]), zoom, {
      animate: false,
    });
  }
}

function centerOnCar() {
  if (!state.position) {
    el.hint.textContent = "No position yet — waiting for GPS, or use Demo in the menu.";
    return;
  }
  setFollow(true, true);
}

async function persistCameras() {
  await saveCameras(state.cameras);
  renderCameras();
  renderRouteCameras();
}

function renderCameras() {
  state.camLayer.clearLayers();
  state.camMarkers = new Map();
  state.alertCamId = null;
  for (const cam of state.cameras) {
    const m = L.marker([cam.lat, cam.lng], {
      icon: camIcon(),
      title: cam.name || "AWAS camera",
      alt: cam.name || "AWAS camera",
    }).addTo(state.camLayer);
    m.bindPopup(
      `<strong>${escapeHtml(cam.name || "AWAS")}</strong><br/>` +
        (Number.isFinite(cam.limit) ? `Limit ${cam.limit} km/h<br/>` : "") +
        `${cam.lat.toFixed(5)}, ${cam.lng.toFixed(5)}` +
        (cam.note ? `<br/><em>${escapeHtml(cam.note)}</em>` : "") +
        `<br/><button type="button" class="popup-edit" data-edit-cam="${escapeHtml(cam.id)}">Edit camera</button>`
    );
    m.getElement?.()?.setAttribute(
      "aria-label",
      `AWAS camera ${cam.name || ""}${Number.isFinite(cam.limit) ? `, limit ${cam.limit} km/h` : ""}`
    );
    state.camMarkers.set(cam.id, m);
  }

  el.camCount.textContent = String(state.cameras.length);
  el.camList.innerHTML = "";
  if (!state.cameras.length) {
    el.camList.innerHTML = '<li class="muted">No cameras yet.</li>';
    return;
  }
  for (const cam of state.cameras) {
    const li = document.createElement("li");
    const limit = Number.isFinite(cam.limit)
      ? `<span class="limit-chip" aria-label="limit ${cam.limit} km/h">${cam.limit}</span>`
      : "";
    li.innerHTML = `
      <button type="button" class="cam-main">
        <span>${escapeHtml(cam.name || "AWAS")}</span>${limit}
        <span class="meta">${cam.lat.toFixed(5)}, ${cam.lng.toFixed(5)}</span>
      </button>
      <button type="button" class="cam-remove" aria-label="Remove ${escapeHtml(cam.name || "camera")}">Remove</button>`;
    li.querySelector(".cam-main").addEventListener("click", () => openCameraEditor(cam));
    li.querySelector(".cam-remove").addEventListener("click", () => removeCamera(cam));
    el.camList.appendChild(li);
  }
}

/* ---------- Camera add / edit ---------- */

function setAddCamMode(on) {
  state.addingCam = on;
  el.addCamBar.classList.toggle("hidden", !on);
  el.app.classList.toggle("adding-cam", on);
  if (on) {
    openDrawer(false);
    setDestMode(false);
    el.routeMode.checked = false;
    setFollow(false);
    el.hint.textContent = "Tap the map where the camera is. Zoom in for accuracy.";
  } else if (el.hint.textContent.startsWith("Tap the map where")) {
    el.hint.textContent = "";
  }
}

async function openCameraEditor(cam, point = null) {
  const isNew = !cam;
  const at = cam || point;
  const body = `
    <label class="field">
      <span>Name</span>
      <input type="text" name="name" maxlength="60" autocomplete="off"
        value="${escapeHtml(cam?.name || "AWAS camera")}" />
    </label>
    <label class="field">
      <span>Speed limit (km/h) · optional</span>
      <input type="number" name="limit" min="20" max="150" step="5" inputmode="numeric"
        value="${Number.isFinite(cam?.limit) ? cam.limit : ""}"
        placeholder="${state.defaultLimitKmh ? `Default ${state.defaultLimitKmh}` : "Unknown"}" />
      <span class="field-error" data-err aria-live="polite"></span>
    </label>
    <p class="muted">${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}</p>`;
  const actions = [];
  if (!isNew) actions.push({ label: "Delete", value: "delete", kind: "danger ghost" });
  actions.push(
    { label: "Cancel", value: null, kind: "ghost" },
    { label: isNew ? "Add camera" : "Save", value: "save", kind: "primary", submit: true }
  );

  const res = await showSheet({
    title: isNew ? "New AWAS camera" : "Edit camera",
    body,
    actions,
    dismissValue: null,
    collect: (v, root) => {
      if (v !== "save") return v;
      const nameEl = root.querySelector('[name="name"]');
      const limitEl = root.querySelector('[name="limit"]');
      const err = root.querySelector("[data-err]");
      const raw = limitEl.value.trim();
      const n = Number(raw);
      if (raw !== "" && !(Number.isFinite(n) && n >= 20 && n <= 150)) {
        limitEl.setAttribute("aria-invalid", "true");
        err.textContent = "Enter a limit between 20 and 150, or leave it empty.";
        limitEl.focus();
        return undefined;
      }
      return { name: nameEl.value.trim() || "AWAS camera", limit: raw === "" ? null : Math.round(n) };
    },
  });

  if (!res) return;
  if (res === "delete") {
    removeCamera(cam);
    return;
  }
  if (isNew) {
    const created = {
      id: uid(),
      name: res.name,
      lat: point.lat,
      lng: point.lng,
      note: "User added",
    };
    if (res.limit != null) created.limit = res.limit;
    state.cameras.push(created);
    await persistCameras();
    updateHud();
    toast(`Added “${created.name}”`, {
      actionLabel: "Undo",
      onAction: async () => {
        state.cameras = state.cameras.filter((c) => c.id !== created.id);
        await persistCameras();
        updateHud();
      },
    });
  } else {
    const target = state.cameras.find((c) => c.id === cam.id);
    if (!target) return;
    target.name = res.name;
    if (res.limit == null) delete target.limit;
    else target.limit = res.limit;
    await persistCameras();
    updateHud();
    toast("Camera saved");
  }
}

async function removeCamera(cam) {
  const idx = state.cameras.findIndex((c) => c.id === cam.id);
  if (idx < 0) return;
  const [removed] = state.cameras.splice(idx, 1);
  state.map.closePopup();
  await persistCameras();
  updateHud();
  toast(`Removed “${removed.name || "camera"}”`, {
    actionLabel: "Undo",
    onAction: async () => {
      state.cameras.splice(Math.min(idx, state.cameras.length), 0, removed);
      await persistCameras();
      updateHud();
    },
  });
}

/** Replace the whole list, with undo. */
async function replaceCameras(next, message) {
  const before = state.cameras.map((c) => ({ ...c }));
  state.cameras = next;
  await persistCameras();
  updateHud();
  toast(message, {
    actionLabel: "Undo",
    onAction: async () => {
      state.cameras = before;
      await persistCameras();
      updateHud();
    },
  });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const MAX_RECENT = 8;

function openSearch(open) {
  el.searchPanel.classList.toggle("hidden", !open);
  if (open) {
    el.routePicker.classList.add("hidden");
    openDrawer(false);
    el.searchResults.innerHTML = "";
    renderRecentSearches();
    setTimeout(() => el.searchInput.focus(), 50);
  }
}

function placeKey(place) {
  return `${place.lat.toFixed(5)},${place.lng.toFixed(5)}`;
}

async function rememberSearch(place) {
  if (!place || !Number.isFinite(place.lat) || !Number.isFinite(place.lng)) return;
  const entry = {
    name: place.name || `Pin ${place.lat.toFixed(4)}, ${place.lng.toFixed(4)}`,
    lat: place.lat,
    lng: place.lng,
    at: Date.now(),
  };
  const key = placeKey(entry);
  state.recentSearches = [
    entry,
    ...state.recentSearches.filter((r) => placeKey(r) !== key),
  ].slice(0, MAX_RECENT);
  await setMeta("recentSearches", state.recentSearches);
  renderRecentSearches();
}

function renderRecentSearches() {
  const list = el.recentList;
  if (!list) return;
  list.innerHTML = "";
  const items = state.recentSearches || [];
  if (!items.length) {
    el.recentBlock.classList.add("hidden");
    return;
  }
  el.recentBlock.classList.remove("hidden");
  for (const place of items) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.innerHTML = `${escapeHtml(place.name)}<span class="meta">${place.lat.toFixed(5)}, ${place.lng.toFixed(5)}</span>`;
    btn.addEventListener("click", async () => {
      openSearch(false);
      state.destMode = false;
      el.btnDest.classList.remove("active");
      await setDestination({
        lat: place.lat,
        lng: place.lng,
        name: place.name,
      });
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
}

function setDestMode(on) {
  state.destMode = on;
  el.btnDest.classList.toggle("active", on);
  if (on) {
    el.routeMode.checked = false;
    openSearch(true);
    el.hint.textContent = "Search a place, or tap the map to set destination.";
  } else {
    openSearch(false);
    if (!el.routeMode.checked) {
      el.hint.textContent =
        "GPS tracks automatically. Tap Search for a destination.";
    }
  }
}

async function onMapClick(e) {
  const point = { lat: e.latlng.lat, lng: e.latlng.lng };

  if (state.destMode) {
    setDestMode(false);
    await setDestination({
      ...point,
      name: `Map pin ${point.lat.toFixed(4)}, ${point.lng.toFixed(4)}`,
    });
    return;
  }

  if (el.routeMode.checked) {
    if (state.routePoints.length >= 2) state.routePoints = [];
    state.routePoints.push(point);
    drawCorridor();
    return;
  }

  if (state.addingCam) {
    setAddCamMode(false);
    await openCameraEditor(null, point);
  }
  // A plain tap no longer adds a camera — use "Add on map" or long-press.
}

async function setDestination(dest) {
  state.destination = dest;
  state.offRouteHits = 0;
  state.selectedRoute = null;
  state.pendingRoute = null;
  clearAltLayers();
  if (state.navLine) {
    state.map.removeLayer(state.navLine);
    state.navLine = null;
  }
  if (state.destMarker) state.map.removeLayer(state.destMarker);
  state.destMarker = L.marker([dest.lat, dest.lng], { icon: destIcon() }).addTo(
    state.map
  );
  const destLabel = dest.name || "Destination";
  state.destMarker.bindPopup(escapeHtml(destLabel));

  const origin = state.position || {
    lat: state.map.getCenter().lat,
    lng: state.map.getCenter().lng,
  };

  el.navInfo.textContent = dest.name
    ? `To: ${dest.name.split(",")[0]} — fetching routes…`
    : "Fetching routes…";
  setStatus("Routing…", "info");
  el.hint.textContent = "Fetching route options…";
  openSearch(false);

  const routes = await loadRouteOptions(origin, dest);
  state.routeAlternatives = routes;
  await setMeta("destination", dest);
  await setMeta("selectedRoute", null);
  await rememberSearch(dest);
  openRoutePicker(routes);
  el.hint.textContent = "Preview a route, then tap OK to confirm.";
}

/** Always returns ≥1 route (OSRM with snap, else straight). */
async function loadRouteOptions(origin, destination, vias = []) {
  try {
    const routes = await fetchRoutes(origin, destination, { vias });
    if (routes?.length) return routes;
  } catch (err) {
    console.warn(err);
  }
  el.hint.textContent = "No road route found — using direct path option.";
  return straightRoute(origin, destination);
}

function closeRoutePicker() {
  el.routePicker.classList.add("hidden");
  el.app.classList.remove("sheet-open");
  state.pendingRoute = null;
  if (el.btnConfirmRoute) el.btnConfirmRoute.disabled = true;
}

function openRoutePicker(routes) {
  if (!routes?.length) return;
  state.routeAlternatives = routes;
  openSearch(false);
  openDrawer(false);
  el.routePicker.classList.remove("hidden");
  el.app.classList.add("sheet-open");
  el.routeOptions.innerHTML = "";
  const destName = state.destination?.name?.split(",")[0];
  el.routePickerDest.textContent = destName
    ? `To ${destName} · tap a route to preview`
    : "Tap a route to preview it on the map.";

  const camCounts = routes.map((r) => camerasAlongRoute(r.points).length);
  const minCams = Math.min(...camCounts);
  const fewestUnique =
    routes.length > 1 && camCounts.filter((c) => c === minCams).length === 1;

  routes.forEach((route, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "route-card" + (i === 0 ? " selected" : "");
    btn.dataset.routeId = route.id;
    const cams = camCounts[i];
    const tags = [];
    if (i === 0) tags.push('<span class="tag">Fastest</span>');
    if (fewestUnique && cams === minCams) {
      tags.push('<span class="tag green">Fewest cameras</span>');
    }
    if (route.id === "route_straight") {
      tags.push('<span class="tag">Direct line</span>');
    }
    btn.innerHTML = `
      <span class="rc-time">${formatDuration(route.duration)}</span>
      <span class="rc-cams${cams ? "" : " none"}"><strong>${cams}</strong><small>${cams === 1 ? "camera" : "cameras"}</small></span>
      <span class="rc-dist">${formatDistance(route.distance)}</span>
      ${tags.length ? `<span class="rc-tags">${tags.join("")}</span>` : ""}`;
    btn.setAttribute(
      "aria-label",
      `${formatDuration(route.duration)}, ${formatDistance(route.distance)}, ${cams} AWAS cameras`
    );
    btn.addEventListener("click", () => previewRouteChoice(route));
    el.routeOptions.appendChild(btn);
  });
  previewRouteChoice(routes[0]);
  el.hint.textContent = "Preview a route, then tap OK to confirm.";
}

function previewRouteChoice(route) {
  state.pendingRoute = route;
  el.btnConfirmRoute.disabled = false;
  document.querySelectorAll(".route-card").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.routeId === route.id);
  });

  // Keep committed nav line dim if present; highlight preview
  clearAltLayers();
  if (state.navLine) {
    state.navLine.setStyle({ opacity: 0.25, weight: 3 });
  }

  const routes = state.routeAlternatives || [route];
  routes.forEach((r) => {
    const selected = r.id === route.id;
    const latlngs = r.points.map((p) => [p.lat, p.lng]);
    const line = L.polyline(latlngs, {
      color: selected ? "#38bdf8" : "#64748b",
      weight: selected ? 6 : 3,
      opacity: selected ? 0.95 : 0.35,
      dashArray: selected ? null : "6 8",
    }).addTo(state.map);
    state.altRouteLayers.push(line);
  });

  const latlngs = route.points.map((p) => [p.lat, p.lng]);
  if (latlngs.length) {
    setFollow(false);
    // Sheet height is known only after layout
    requestAnimationFrame(() => {
      const sheetH = el.routePicker.offsetHeight || 0;
      const top = el.topbar.offsetHeight;
      state.map.fitBounds(L.latLngBounds(latlngs), {
        paddingTopLeft: [32, top + 16],
        paddingBottomRight: [32, sheetH + 16],
      });
    });
  }
  setStatus("Previewing route", "info");
}

function confirmPendingRoute() {
  if (!state.pendingRoute) return;
  const route = state.pendingRoute;
  selectRoute(route, { fromReroute: false });
  closeRoutePicker();
  setFollow(true, true);
}

async function openRoutesPanel() {
  openDrawer(false);
  openSearch(false);

  if (!state.destination) {
    setStatus("Set a destination first", "warn");
    el.hint.textContent = "Search a destination, then use Route to pick a path.";
    setDestMode(true);
    return;
  }

  setStatus("Loading routes…", "info");
  el.hint.textContent = "Fetching route options…";
  const origin = state.position || {
    lat: state.map.getCenter().lat,
    lng: state.map.getCenter().lng,
  };
  const routes = await loadRouteOptions(origin, state.destination);
  openRoutePicker(routes);
}

function previewAlternatives(routes) {
  clearAltLayers();
  routes.forEach((route, i) => {
    const latlngs = route.points.map((p) => [p.lat, p.lng]);
    const line = L.polyline(latlngs, {
      color: i === 0 ? "#38bdf8" : "#64748b",
      weight: i === 0 ? 5 : 3,
      opacity: i === 0 ? 0.85 : 0.45,
      dashArray: i === 0 ? null : "6 8",
    }).addTo(state.map);
    state.altRouteLayers.push(line);
  });
  const all = routes.flatMap((r) => r.points.map((p) => [p.lat, p.lng]));
  if (all.length) {
    state.map.fitBounds(L.latLngBounds(all), fitPadding());
    setFollow(false);
  }
}

function clearAltLayers() {
  for (const layer of state.altRouteLayers) {
    state.map.removeLayer(layer);
  }
  state.altRouteLayers = [];
}

function selectRoute(route, opts = {}) {
  const { quiet = false, fromReroute = false } = opts;
  state.selectedRoute = route;
  state.pendingRoute = null;
  state.offRouteHits = 0;
  clearAltLayers();
  if (state.navLine) {
    state.map.removeLayer(state.navLine);
    state.navLine = null;
  }
  const latlngs = route.points.map((p) => [p.lat, p.lng]);
  state.navLine = L.polyline(latlngs, {
    color: "#38bdf8",
    weight: 5,
    opacity: 0.9,
  }).addTo(state.map);

  const persistPts = samplePoints(route.points, 80);
  state.routePoints = persistPts;
  drawCorridor(false);
  el.btnCacheRoute.disabled = persistPts.length < 2;

  const destName = state.destination?.name
    ? state.destination.name.split(",")[0]
    : "Destination";
  el.navInfo.textContent = `${fromReroute ? "Rerouted · " : ""}${destName} — ${route.summary}`;
  el.routeInfo.textContent = `Nav route ready to cache (${route.points.length} pts).`;
  if (!quiet) closeRoutePicker();
  setStatus(fromReroute ? "Rerouted" : "Route confirmed", "info");
  if (!quiet) {
    el.hint.textContent = fromReroute
      ? "Back on a new route from your current path."
      : "Route confirmed. Tap the camera count for the list.";
  }

  // If demo is running, keep it on the new geometry from nearest point forward
  if (state.demoActive && state.demoPos && route.points?.length >= 2) {
    state.demoPath = route.points.map((p) => ({ lat: p.lat, lng: p.lng }));
    const near = nearestPolylineIndex(state.demoPos, state.demoPath);
    state.demoPathIndex = Math.min(near.index, state.demoPath.length - 2);
  }

  setMeta("selectedRoute", {
    id: route.id,
    distance: route.distance,
    duration: route.duration,
    summary: route.summary,
    points: persistPts,
    steps: route.steps || [],
  });
  setMeta("destination", state.destination);
  renderRouteCameras();
  updateHud();
  if (state.position) updateTurnCard(state.position);
}

/** Cameras within corridor of the selected route, ordered along the path. */
function camerasAlongRoute(routePoints) {
  if (!routePoints?.length) return [];
  const along = [];
  for (const cam of state.cameras) {
    const off = distanceToPolyline(cam, routePoints);
    if (off > ROUTE_CAM_CORRIDOR_M) continue;
    along.push({
      cam,
      offsetM: off,
      alongM: progressAlongPolyline(cam, routePoints).alongM,
    });
  }
  along.sort((a, b) => a.alongM - b.alongM);
  return along;
}

function renderRouteCameras() {
  const list = el.routeCamList;
  const routePts = state.selectedRoute?.points;
  const along = camerasAlongRoute(routePts);
  el.routeCamCount.textContent = String(along.length);
  list.innerHTML = "";

  if (!routePts?.length) {
    el.routeCamEmpty.classList.remove("hidden");
    el.routeCamEmpty.textContent =
      "Set a destination and choose a route to see AWAS cameras along it.";
    return;
  }
  if (!along.length) {
    el.routeCamEmpty.classList.remove("hidden");
    el.routeCamEmpty.textContent =
      "No cameras within ~800 m of this route. Check map or reset LPT list.";
    return;
  }

  el.routeCamEmpty.classList.add("hidden");
  for (const item of along) {
    const { cam, alongM, offsetM } = item;
    const li = document.createElement("li");
    li.dataset.along = String(alongM);
    li.innerHTML = `
      <div>
        <div>${escapeHtml(cam.name || "AWAS")}</div>
        <div class="meta">${Number.isFinite(cam.limit) ? `Limit ${cam.limit} km/h · ` : ""}~${formatDistance(alongM)} along route · ${Math.round(offsetM)} m off path</div>
      </div>
      <button type="button" class="dist-tag" data-id="${cam.id}">Show</button>`;
    li.querySelector("button").addEventListener("click", () => {
      openDrawer(false);
      setFollow(false);
      state.map.setView([cam.lat, cam.lng], 14);
    });
    list.appendChild(li);
  }
}

function formatDuration(sec) {
  if (!Number.isFinite(sec)) return "—";
  const mins = Math.max(1, Math.round(sec / 60));
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)} h ${mins % 60} min`;
}

function samplePoints(points, maxCount) {
  if (points.length <= maxCount) return points.map((p) => ({ ...p }));
  const out = [];
  const step = (points.length - 1) / (maxCount - 1);
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round(i * step);
    out.push({ ...points[idx] });
  }
  return out;
}

function clearNavigation() {
  state.destination = null;
  state.selectedRoute = null;
  state.routeAlternatives = [];
  state.offRouteHits = 0;
  clearAltLayers();
  if (state.navLine) {
    state.map.removeLayer(state.navLine);
    state.navLine = null;
  }
  if (state.destMarker) {
    state.map.removeLayer(state.destMarker);
    state.destMarker = null;
  }
  closeRoutePicker();
  el.navInfo.textContent = "No destination set.";
  setMeta("destination", null);
  setMeta("selectedRoute", null);
  setDestMode(false);
  renderRouteCameras();
  el.turnCard.classList.add("hidden");
}

function drawCorridor(fit = true) {
  if (state.routeLine) {
    state.map.removeLayer(state.routeLine);
    state.routeLine = null;
  }
  if (!state.routePoints.length) {
    if (!state.selectedRoute) {
      el.routeInfo.textContent = "No route set.";
      el.btnCacheRoute.disabled = true;
    }
    return;
  }
  const latlngs = state.routePoints.map((p) => [p.lat, p.lng]);
  // Only show dashed corridor if no nav line
  if (!state.navLine) {
    state.routeLine = L.polyline(latlngs, {
      color: "#38bdf8",
      weight: 4,
      dashArray: state.routePoints.length < 2 ? null : "8 8",
    }).addTo(state.map);
  }

  if (state.routePoints.length === 1) {
    el.routeInfo.textContent = "Start set — tap map for end point.";
    el.btnCacheRoute.disabled = true;
  } else {
    if (!state.selectedRoute) {
      const d = distanceMeters(state.routePoints[0], state.routePoints[state.routePoints.length - 1]);
      el.routeInfo.textContent = `Corridor ~${formatDistance(d)}. Cache pads ~1.2 km around it.`;
    }
    el.btnCacheRoute.disabled = false;
    if (fit && state.routeLine) {
      state.map.fitBounds(state.routeLine.getBounds(), fitPadding());
    }
  }
  setMeta("route", state.routePoints);
}

function updateUserMarker(pos) {
  // Only update targets — rAF loop smoothly moves marker + map (~60fps)
  state.targetPos = {
    lat: pos.lat,
    lng: pos.lng,
    t: pos.t ?? Date.now(),
  };
  state.targetSpeed = pos.speed || 0;

  if (!state.displayPos) {
    state.displayPos = { lat: pos.lat, lng: pos.lng };
  }

  const latlng = [state.displayPos.lat, state.displayPos.lng];
  if (!state.userMarker) {
    state.userMarker = L.marker(latlng, {
      icon: userIcon(),
      zIndexOffset: 1000,
    }).addTo(state.map);
  }

  if (pos.accuracy && pos.accuracy < 200) {
    if (!state.accuracyCircle) {
      state.accuracyCircle = L.circle(latlng, {
        radius: pos.accuracy,
        color: "#38bdf8",
        weight: 1,
        fillOpacity: 0.08,
      }).addTo(state.map);
    } else {
      state.accuracyCircle.setRadius(pos.accuracy);
    }
  }

  if (state.follow) {
    state.suppressFollowUntil = Date.now() + 250;
    const zoom = zoomForSpeed(pos.speed);
    const now = Date.now();
    const prev = state.targetZoom;
    const zoomChanged = prev == null || Math.abs(zoom - prev) >= 0.25;
    const zoomingIn = prev != null && zoom > prev;
    const throttleMs = zoomingIn ? 900 : 1600;
    if (zoomChanged && now - state.lastZoomAt > throttleMs) {
      state.targetZoom = zoom;
      state.pendingZoom = zoom;
      state.lastZoomAt = now;
    }
  }
}

function smoothDisplayPos(dt) {
  if (!state.targetPos) return null;

  // Dead-reckon a little between sparse GPS/demo ticks so motion stays continuous
  const ageSec = Math.max(0, (Date.now() - (state.targetPos.t || Date.now())) / 1000);
  let goal = { lat: state.targetPos.lat, lng: state.targetPos.lng };
  if (state.targetSpeed > 0.8 && ageSec > 0.02 && ageSec < 1.2) {
    goal = destinationPoint(
      state.targetPos,
      state.displayHeading,
      state.targetSpeed * Math.min(ageSec, 0.7)
    );
  }

  if (!state.displayPos) {
    state.displayPos = { lat: goal.lat, lng: goal.lng };
    return state.displayPos;
  }

  const gap = distanceMeters(state.displayPos, goal);
  if (gap > 90) {
    // Teleport / first lock — snap
    state.displayPos = { lat: goal.lat, lng: goal.lng };
    return state.displayPos;
  }

  // Exponential ease (~180ms time-constant) → smooth 60fps glide
  const alpha = 1 - Math.exp(-dt / 0.18);
  state.displayPos = {
    lat: state.displayPos.lat + (goal.lat - state.displayPos.lat) * alpha,
    lng: state.displayPos.lng + (goal.lng - state.displayPos.lng) * alpha,
  };
  return state.displayPos;
}

function startOrientationLoop() {
  if (state.orientRaf) return;
  state.lastOrientTs = performance.now();

  const tick = (now) => {
    state.orientRaf = requestAnimationFrame(tick);
    if (LITE_MAP && now - state.lastOrientTs < 100) return; // light map: ~10 updates a second
    const dt = Math.min(LITE_MAP ? 0.25 : 0.05, Math.max(0.001, (now - state.lastOrientTs) / 1000));
    state.lastOrientTs = now;

    // Smooth travel heading
    const hDelta = angleDelta(state.displayHeading, state.heading);
    if (Math.abs(hDelta) > 40) {
      state.displayHeading = normDeg(state.heading);
    } else if (Math.abs(hDelta) > 0.15) {
      const step =
        Math.sign(hDelta) *
        Math.min(Math.abs(hDelta) * Math.min(1, 12 * dt), 200 * dt);
      state.displayHeading = normDeg(state.displayHeading + step);
    }

    // mapUp = geographic dir at top of screen (0 = north-up)
    const upTarget = state.headingUp ? state.displayHeading : 0;
    const upDelta = angleDelta(state.mapUp, upTarget);
    if (Math.abs(upDelta) > 40) {
      state.mapUp = normDeg(upTarget);
      applyMapBearing(state.mapUp);
    } else if (Math.abs(upDelta) > 0.2) {
      const maxRate = Math.abs(upDelta) > 60 ? 40 : 65; // deg/s
      const step =
        Math.sign(upDelta) *
        Math.min(Math.abs(upDelta) * Math.min(1, 4 * dt), maxRate * dt);
      state.mapUp = normDeg(state.mapUp + step);
      applyMapBearing(state.mapUp);
    } else if (!state.headingUp && Math.abs(state.mapUp) > 0.01) {
      state.mapUp = 0;
      applyMapBearing(0);
    }

    const pos = smoothDisplayPos(dt);
    if (pos) {
      if (state.userMarker) {
        state.userMarker.setLatLng([pos.lat, pos.lng]);
      }
      if (state.accuracyCircle) {
        state.accuracyCircle.setLatLng([pos.lat, pos.lng]);
      }

      if (state.follow) {
        state.suppressFollowUntil = Date.now() + 200;
        const zoom =
          state.pendingZoom != null
            ? state.pendingZoom
            : state.map.getZoom();
        if (state.pendingZoom != null) {
          state.map.setView([pos.lat, pos.lng], zoom, { animate: false });
          state.pendingZoom = null;
        }
        // Instant pan every frame — car sits in the lower part of the visible map
        state.map.panTo(followCenterFor([pos.lat, pos.lng]), {
          animate: false,
          noMoveStart: true,
        });
      }
      if (state.alertLine) {
        const pts = state.alertLine.getLatLngs();
        if (pts.length === 2) {
          state.alertLine.setLatLngs([[pos.lat, pos.lng], pts[1]]);
        }
      }
    }

    syncArrowDom();
  };

  state.orientRaf = requestAnimationFrame(tick);
}

function setHeadingUp(on) {
  state.headingUp = on;
  el.btnHeading.classList.toggle("active", on);
  el.btnHeading.setAttribute("aria-pressed", on ? "true" : "false");
  el.headingFabLabel.innerHTML = on ? ICON.headingUp : "N";
  el.btnHeading.title = on
    ? "Heading up — map follows car (tap for north up)"
    : "North up (tap for heading up)";
  if (!state.rotateSupported && on) {
    el.hint.textContent =
      "Map rotate plugin unavailable — arrow still shows direction. Try a hard refresh.";
  }
  // Snap map orientation on toggle so it isn't confusing mid-turn
  state.mapUp = on ? state.displayHeading : 0;
  applyMapBearing(state.mapUp);
  syncArrowDom();
  setMeta("headingUp", on);
}

/**
 * Speed-based zoom while navigating.
 * Slow → close (road / intersections); fast → only a bit wider (never too far out).
 * Range ~18 (stopped) → ~15 (highway).
 */
function zoomForSpeed(speedMps) {
  const kmh = Math.max(0, (speedMps || 0) * 3.6);
  // 0 km/h → 18.0, 40 → 17.0, 70 → 16.25, 100 → 15.5, 120+ → 15.0
  const t = Math.min(kmh, 120) / 120;
  const zoom = 18 - t * 3;
  return Math.round(zoom * 4) / 4;
}

async function requestWakeLock() {
  if (!("wakeLock" in navigator)) return;
  try {
    if (state.wakeLock) return;
    state.wakeLock = await navigator.wakeLock.request("screen");
    state.wakeLock.addEventListener("release", () => {
      state.wakeLock = null;
    });
  } catch (err) {
    console.warn("Wake Lock unavailable:", err.message);
  }
}

function setupWakeLock() {
  requestWakeLock();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") requestWakeLock();
  });
  // Some browsers drop the lock after idle; refresh periodically while page is open
  setInterval(() => {
    if (document.visibilityState === "visible" && !state.wakeLock) {
      requestWakeLock();
    }
  }, 30000);
}

function applyPosition(fix, reportedSpeed = null) {
  state.lastFixAt = Date.now();
  const next = {
    lat: fix.lat,
    lng: fix.lng,
    t: fix.t ?? Date.now(),
    accuracy: fix.accuracy,
    speed: 0,
    heading: fix.heading,
  };
  next.speed = estimateSpeed(state.position, next, reportedSpeed);

  // Direction of travel over a 20 m baseline, so GPS jitter can't spin it
  if (!state.courseAnchor) state.courseAnchor = next;
  else if (next.speed > 1.5 && distanceMeters(state.courseAnchor, next) >= 20) {
    state.course = bearingDegrees(state.courseAnchor, next);
    state.courseAnchor = next;
  }

  // Travel direction = where the car is actually moving (Waze-style).
  // Route bearing is only a fallback when nearly stopped — and must agree
  // with recent motion, otherwise it points the wrong way along the road.
  let moveHdg = null;
  if (state.position) {
    const moved = distanceMeters(state.position, next);
    if (moved >= 2) {
      moveHdg = bearingDegrees(state.position, next);
    }
  }
  const gpsHdg =
    typeof fix.heading === "number" &&
    Number.isFinite(fix.heading) &&
    next.speed > 1.2
      ? normDeg(fix.heading)
      : null;

  const routePts = activeRoutePoints();
  let routeHdg =
    routePts?.length >= 2 ? routeHeadingDegrees(next, routePts, 25) : null;
  if (
    routeHdg != null &&
    Math.abs(angleDelta(state.course ?? moveHdg ?? state.heading, routeHdg)) > 90
  ) {
    // Polyline order opposite to travel — flip so arrow stays parallel to driving
    routeHdg = normDeg(routeHdg + 180);
  }

  let newHdg = null;
  if (moveHdg != null && next.speed > 1.0) {
    if (
      routeHdg != null &&
      Math.abs(angleDelta(moveHdg, routeHdg)) <= 75
    ) {
      newHdg = routeHdg; // on-route: stable road-parallel heading
    } else {
      newHdg = moveHdg; // trust real motion
    }
  } else if (state.course != null) {
    newHdg = null; // stopped or crawling: keep the last direction
  } else if (gpsHdg != null) {
    newHdg = gpsHdg;
  } else if (routeHdg != null) {
    newHdg = routeHdg;
  } else if (moveHdg != null) {
    newHdg = moveHdg;
  }

  if (newHdg != null && Number.isFinite(newHdg)) {
    state.heading = normDeg(newHdg);
    if (Math.abs(angleDelta(state.displayHeading, state.heading)) > 40) {
      state.displayHeading = state.heading;
      if (state.headingUp) {
        state.mapUp = state.displayHeading;
        applyMapBearing(state.mapUp);
      }
      syncArrowDom();
    }
  }

  state.prevPosition = state.position;
  state.position = next;

  state.trail.push({ lat: next.lat, lng: next.lng, t: next.t });
  if (state.trail.length > 40) state.trail.shift();

  updateUserMarker(next);
  updateHud();
  updateTurnCard(next);
  maybeReroute(next);
}

function maybeReroute(pos) {
  if (state.demoActive) return; // demo stays on its path
  if (!state.destination || !state.selectedRoute?.points?.length) return;
  if (state.rerouting) return;

  const off = distanceToPolyline(pos, state.selectedRoute.points);
  if (off > OFF_ROUTE_M) {
    state.offRouteHits += 1;
  } else {
    state.offRouteHits = 0;
    return;
  }

  if (state.offRouteHits < OFF_ROUTE_HITS) return;
  if (Date.now() - state.lastRerouteAt < REROUTE_COOLDOWN_MS) return;

  state.offRouteHits = 0;
  rerouteFromCurrent("Off route — recalculating…");
}

async function rerouteFromCurrent(statusMsg = "Rerouting…") {
  if (!state.destination || state.rerouting) return;
  const origin = state.position;
  if (!origin) return;

  state.rerouting = true;
  state.lastRerouteAt = Date.now();
  setStatus(statusMsg, "warn");
  el.hint.textContent = statusMsg;

  // Use a recent trail point as via so the new route respects where you came from
  const vias = [];
  if (state.trail.length >= 8) {
    const via = state.trail[Math.floor(state.trail.length * 0.5)];
    const dVia = distanceMeters(origin, via);
    if (dVia > 80 && dVia < 2500) vias.push(via);
  }

  try {
    const routes = await loadRouteOptions(origin, state.destination, vias);
    state.routeAlternatives = routes;
    // Auto-apply best on derail; user can open Route anytime to change
    selectRoute(routes[0], { fromReroute: true });
    el.hint.textContent = "Rerouted. Tap Route to preview other options.";
  } catch (err) {
    console.warn(err);
    setStatus("Reroute failed", "warn");
    el.hint.textContent = "Could not reroute — staying on previous path.";
  } finally {
    state.rerouting = false;
  }
}

function nextCamera(pos) {
  return pickNextCamera({
    pos,
    course: state.course,
    cameras: state.cameras,
    route: state.selectedRoute?.points,
    corridorM: ROUTE_CAM_CORRIDOR_M,
    tracker: state.tracker,
  });
}

/** Forget direction and passed cameras (position jumps: demo start / stop). */
function resetDirection() {
  state.course = null;
  state.courseAnchor = null;
  state.tracker = createTracker();
}

/* ---------- Scroll through cameras ---------- */

const BROWSE_TIMEOUT_MS = 12000;

/** All cameras in driving order: along the route, else along LPT1/LPT2. */
function browseList() {
  let line = state.selectedRoute?.points;
  let list = line?.length >= 2 ? camerasAlongRoute(line).map((a) => a.cam) : [];
  if (!list.length) {
    line = LPT_CAMERAS;
    list = state.cameras
      .map((cam) => ({ cam, at: progressAlongPolyline(cam, line).alongM }))
      .sort((a, b) => a.at - b.at)
      .map((a) => a.cam);
  }
  if (state.position && travelSign(state.position, state.course, line) < 0) list.reverse();
  return list;
}

function browseStep(step) {
  const list = browseList();
  if (!list.length) return;
  const currentId = state.browse?.id ?? state.liveCamId;
  let i = list.findIndex((c) => c.id === currentId);
  if (i < 0) i = step > 0 ? -1 : list.length;
  const cam = list[Math.max(0, Math.min(list.length - 1, i + step))];
  clearTimeout(state.browse?.timer);
  state.browse = {
    id: cam.id,
    liveAtStart: state.browse ? state.browse.liveAtStart : state.liveCamId,
    timer: setTimeout(() => endBrowse(), BROWSE_TIMEOUT_MS),
  };
  setFollow(false);
  state.map.setView([cam.lat, cam.lng], 15, { animate: false });
  updateHud();
}

function endBrowse({ follow = true } = {}) {
  if (!state.browse) return;
  clearTimeout(state.browse.timer);
  state.browse = null;
  if (follow) setFollow(true, true);
  updateHud();
}

/** While scrolling, the camera card shows the picked camera instead of the next one. */
function renderBrowse() {
  const list = state.browse ? browseList() : [];
  const i = list.findIndex((c) => c.id === state.browse?.id);
  el.btnCamLive.classList.toggle("hidden", i < 0);
  el.btnCamPrev.disabled = !state.cameras.length || i === 0;
  el.btnCamNext.disabled = !state.cameras.length || (i >= 0 && i === list.length - 1);
  if (i < 0) return;
  const cam = list[i];
  const d = state.position ? distanceMeters(state.position, cam) : null;
  el.camLabel.textContent = `Camera ${i + 1} of ${list.length}`;
  el.nextDist.textContent = d == null ? "—" : formatDistance(d);
  el.nextCamName.textContent = cam.name || "AWAS camera";
  el.nextEtaWrap.classList.add("hidden");
  setLimitSign(cameraLimit(cam));
}

function cameraLimit(cam) {
  if (cam && Number.isFinite(cam.limit) && cam.limit > 0) {
    return { kmh: cam.limit, assumed: false };
  }
  return state.defaultLimitKmh > 0
    ? { kmh: state.defaultLimitKmh, assumed: true }
    : null;
}

function approachLevel(d, radius) {
  if (d > radius) return 0;
  if (d <= Math.min(ALERT_NOW_M, radius * 0.15)) return 4;
  if (d <= radius * 0.25) return 3;
  if (d <= radius * 0.5) return 2;
  return 1;
}

function setApproach(level, clear = false) {
  el.approach.dataset.level = String(level);
  el.approach.setAttribute("aria-valuenow", String(level));
  el.approach.classList.toggle("clear", clear);
}

function setSpeedDisplay(pos, limit) {
  const kmh = pos ? Math.round(Math.max(0, pos.speed || 0) * 3.6) : null;
  el.speedVal.textContent = kmh == null ? "—" : String(kmh);
  const over = kmh != null && limit && kmh > limit.kmh;
  el.speedBox.classList.toggle("over", !!over);
}

function setLimitSign(limit) {
  if (!limit) {
    el.limitVal.textContent = "—";
    el.limitSign.classList.add("empty");
    el.limitSign.classList.remove("assumed");
    el.limitSign.title = "No speed limit known";
    return;
  }
  el.limitSign.classList.remove("empty");
  el.limitVal.textContent = String(limit.kmh);
  el.limitSign.classList.toggle("assumed", limit.assumed);
  el.limitSign.title = limit.assumed
    ? `Assumed limit ${limit.kmh} km/h (camera has no limit set)`
    : `Camera limit ${limit.kmh} km/h`;
}

function updateHud() {
  updateLiveHud();
  renderBrowse();
}

function updateLiveHud() {
  const radius = state.alertRadiusM;
  const pos = state.position;

  const nearest = pos && state.cameras.length ? nextCamera(pos) : null;
  el.camLabel.textContent = "Next camera";

  if (!nearest) {
    state.liveCamId = null;
    el.nextDist.textContent = "—";
    el.nextEta.textContent = "—";
    el.nextEtaWrap.classList.add("hidden");
    el.nextCamName.textContent = !state.cameras.length
      ? "No cameras loaded"
      : pos ? "No camera ahead" : "Waiting for GPS…";
    setSpeedDisplay(pos, null);
    setLimitSign(null);
    setApproach(0);
    setAlertState(null);
    stopAlertSound();
    resetVoiceAlerts();
    updateCamsAhead(pos);
    setSpeedDisplay(pos, null);
    updateMini({
      speedKmh: pos ? Math.round(Math.max(0, pos.speed || 0) * 3.6) : null,
      limitKmh: null,
      distM: null,
      alerting: false,
      status: !state.cameras.length ? "No cameras loaded"
        : state.gpsError ? "No GPS" : pos ? "No camera ahead" : "Waiting for GPS…",
      fixAt: pos ? state.lastFixAt : null,
    });
    return;
  }

  // A new camera gets its own alert, even if the last one was muted
  if (state.liveCamId !== nearest.cam.id) state.alertSilenced = false;
  state.liveCamId = nearest.cam.id;
  const d = nearest.distance;
  const alerting = d <= radius && !nearest.behind;
  if (nearest.behind) el.camLabel.textContent = "Just passed";
  // An alert starting for another camera takes the screen back from browsing
  if (state.browse && alerting && state.browse.liveAtStart !== nearest.cam.id) endBrowse();
  const limit = cameraLimit(nearest.cam);
  el.nextDist.textContent = formatDistance(d);
  el.nextEta.textContent = formatEta(d, pos.speed);
  el.nextEtaWrap.classList.remove("hidden");
  el.nextCamName.textContent = nearest.cam.name || "AWAS camera";
  setSpeedDisplay(pos, limit);
  setLimitSign(limit);

  const level = alerting ? approachLevel(d, radius) : 0;
  setApproach(level, level === 0);
  updateCamsAhead(pos);

  if (alerting) {
    setAlertState(nearest, level);
    el.alertTitle.textContent = `AWAS in ${formatDistance(d)}`;
    const limitTxt = limit ? ` · limit ${limit.kmh}${limit.assumed ? "?" : ""}` : "";
    el.alertSub.textContent = `${nearest.cam.name || "Camera"}${limitTxt} · ${formatEta(d, pos.speed)}`;
    if (!state.alertSilenced) startAlertSound();
    maybeSpeakApproach(nearest.cam.id, d, radius);
    maybeNotifyHidden(nearest, d, limit);
  } else {
    state.alertSilenced = false;
    setAlertState(null);
    stopAlertSound();
    resetVoiceAlerts();
    state.notifiedCamId = null;
  }
  updateMini({
    speedKmh: Math.round(Math.max(0, pos.speed || 0) * 3.6),
    limitKmh: limit?.kmh ?? null,
    limitAssumed: !!limit?.assumed,
    distM: d,
    camName: nearest.cam.name,
    alerting,
    fixAt: state.lastFixAt,
  });
}

/**
 * Backup for when the app is not on screen (minimized / another app in front):
 * a system notification for each new camera, if the user allowed notifications.
 */
function maybeNotifyHidden(nearest, distM, limit) {
  if (document.visibilityState === "visible" && !isMiniActive()) return;
  if (state.notifiedCamId === nearest.cam.id) return;
  state.notifiedCamId = nearest.cam.id;
  const body = `${formatDistance(distM)} ahead · ${nearest.cam.name || "AWAS camera"}` +
    (limit ? ` · limit ${limit.kmh}` : "");
  if (isNative) {
    nativeNotify("Speed camera ahead", body);
    return;
  }
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  navigator.serviceWorker?.ready
    .then((reg) => reg.showNotification("Speed camera ahead", {
      body,
      tag: "awas-camera",
      renotify: true,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      vibrate: [250, 120, 250],
    }))
    .catch(() => {});
}

/* ---------- Minimize (floating mini dashboard) ---------- */

async function minimizeApp() {
  if (isNative) {
    if (state.watchId == null && !state.demoActive) startTracking();
    if (await enterMiniWindow()) return; // floating window over Waze
    // Floating windows turned off for the app: just go to the background (still alerting)
    nativeMinimize();
    toast("Floating window is off for AWAS Alert (Settings → Apps → AWAS Alert → Picture-in-picture). Alerts keep running in the background.", { duration: 9000 });
    return;
  }
  if (isMiniActive()) {
    exitMini();
    return;
  }
  if (miniSupported()) {
    const ok = await enterMini(() => {
      el.btnMinimize?.classList.remove("active");
    });
    if (ok) {
      el.btnMinimize?.classList.add("active");
      if (!state.watchId && !state.demoActive && !state.gpsError) startTracking();
      toast("Minimized — now open Waze. AWAS Alert keeps warning you from the floating window.");
      return;
    }
  }
  await infoSheet({
    title: "Run next to Waze",
    html: `<p class="modal-text">This browser can't float AWAS Alert in a small window. Use split screen so both apps stay on screen:</p>
      <ul>
        <li><strong>Android:</strong> open Recent apps → tap the AWAS Alert icon at the top of its card → <em>Split screen</em> → pick Waze.</li>
        <li><strong>iPhone:</strong> keep AWAS Alert open on screen; iOS pauses web apps in the background.</li>
      </ul>
      <p class="modal-text">If the app is fully hidden, the phone pauses its GPS and alerts stop.</p>
      ${isAndroidBrowser ? `<p class="modal-text"><strong>Better:</strong> install the Android app — it keeps alerting with Waze full screen or the screen off.</p>` : ""}`,
    extra: isAndroidBrowser ? [{ label: "Get Android app", value: "apk", kind: "ghost" }] : [],
  }).then((v) => {
    if (v === "apk") downloadApk();
  });
}

function downloadApk() {
  window.location.href = APK_URL;
  toast("Downloading the app… When done, open the file and allow installing from this source.", { duration: 9000 });
}

/* ---------- App updates (Android) ---------- */

const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
let lastUpdateCheck = 0;

/**
 * Compare the installed build with the latest published one.
 * Automatic checks stay quiet unless there is a new build the user hasn't put off.
 */
async function checkForUpdate({ manual = false } = {}) {
  if (!manual && Date.now() - lastUpdateCheck < UPDATE_CHECK_EVERY_MS) return;
  const btn = document.getElementById("btnCheckUpdate");
  btn.disabled = true;
  try {
    const info = await nativeAppInfo();
    if (!info?.build) throw new Error("Installed version unknown");
    const latest = await latestBuild();
    lastUpdateCheck = Date.now();
    if (latest <= info.build) {
      if (manual) toast(`You have the latest version (${info.version}).`);
      return;
    }
    if (!manual && (await getMeta("updateSkippedBuild", 0)) >= latest) return;

    // Never cover the map with a dialog while driving
    const moving = (state.position?.speed || 0) > 3;
    const busy = moving || isSheetOpen() || el.app.classList.contains("alerting")
      || document.documentElement.classList.contains("mini-window");
    if (!manual && busy) {
      toast("A new version of AWAS Alert is available. Download it from Menu → About when parked.", { duration: 8000 });
      return;
    }
    const choice = await showSheet({
      title: "Update available",
      body: `<p class="modal-text">A newer AWAS Alert is ready (build ${latest}; you have ${info.build}). Download it, then open the file to install.</p>`,
      actions: [
        { label: "Later", value: "later", kind: "ghost" },
        { label: "Download", value: "download", kind: "primary" },
      ],
      dismissValue: "later",
    });
    if (choice === "download") downloadApk();
    else await setMeta("updateSkippedBuild", latest);
  } catch (err) {
    console.warn(err);
    if (manual) toast("Couldn't check for updates. Check your internet connection and try again.");
  } finally {
    btn.disabled = false;
  }
}

async function setupUpdateCheck() {
  document.getElementById("btnCheckUpdate").addEventListener("click", () => {
    openDrawer(false);
    checkForUpdate({ manual: true });
  });
  const info = await nativeAppInfo();
  if (info) document.getElementById("appVersion").textContent = `Version ${info.version}`;
  onAppResume(() => checkForUpdate());
  // First run: don't stack on top of the welcome guide
  if (await getMeta("onboarded", false)) checkForUpdate();
}

/** Tell the user when alerts paused because the app was hidden without Minimize. */
function setupBackgroundWatch() {
  let hiddenAt = 0;
  let fixAtHide = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      fixAtHide = state.lastFixAt || 0;
      return;
    }
    const away = Date.now() - hiddenAt;
    const gotFixes = (state.lastFixAt || 0) > fixAtHide + 5000;
    if (hiddenAt && away > 20000 && !gotFixes && state.watchId != null && !isMiniActive()) {
      toast("Alerts paused while the app was hidden. Use Minimize to keep them on over Waze.", {
        actionLabel: "Minimize",
        onAction: minimizeApp,
        duration: 9000,
      });
    }
    hiddenAt = 0;
  });
}

/** Banner, screen glow, highlighted marker and car→camera line. */
function setAlertState(nearest, level = 0) {
  const camId = nearest?.cam?.id ?? null;
  el.alertBanner.classList.toggle("hidden", !nearest);
  syncMuteButton(!!nearest && state.alertSilenced);
  el.app.classList.toggle("alerting", !!nearest);
  el.app.classList.toggle("alert-now", !!nearest && level >= 4);

  if (state.alertCamId !== camId) {
    const prev = state.camMarkers.get(state.alertCamId);
    prev?.getElement?.()?.querySelector(".cam-marker")?.classList.remove("active");
    state.alertCamId = camId;
    if (camId != null) {
      const m = state.camMarkers.get(camId);
      m?.getElement?.()?.querySelector(".cam-marker")?.classList.add("active");
      m?.setZIndexOffset?.(900);
    }
  }

  if (!nearest) {
    if (state.alertLine) {
      state.map.removeLayer(state.alertLine);
      state.alertLine = null;
    }
    return;
  }
  const from = state.displayPos || state.position;
  const latlngs = [
    [from.lat, from.lng],
    [nearest.cam.lat, nearest.cam.lng],
  ];
  if (!state.alertLine) {
    state.alertLine = L.polyline(latlngs, {
      color: "#ef4444",
      weight: 3,
      opacity: 0.85,
      dashArray: "4 8",
      interactive: false,
    }).addTo(state.map);
  } else {
    state.alertLine.setLatLngs(latlngs);
  }
}

/** "N cameras ahead" chip — only meaningful with a confirmed route. */
function updateCamsAhead(pos) {
  const routePts = state.selectedRoute?.points;
  if (!routePts?.length) {
    el.btnCamsAhead.classList.add("hidden");
    return;
  }
  const along = camerasAlongRoute(routePts);
  const me = pos ? progressAlongPolyline(pos, routePts).alongM : 0;
  const sign = pos ? travelSign(pos, state.course, routePts) : 1;
  const ahead = along.filter((a) => sign * (a.alongM - me) >= -30);
  const n = ahead.length;
  el.camsAheadText.textContent =
    n === 0 ? "No cameras ahead" : `${n} camera${n === 1 ? "" : "s"} ahead`;
  el.btnCamsAhead.classList.toggle("zero", n === 0);
  el.btnCamsAhead.classList.remove("hidden");

  for (const li of el.routeCamList.children) {
    const a = Number(li.dataset.along);
    if (Number.isFinite(a)) li.classList.toggle("passed", sign * (a - me) < -30);
  }
}

function resetVoiceAlerts() {
  state.voiceCamId = null;
  state.voiceLevelsSaid = new Set();
}

function maybeSpeakApproach(camId, distanceM, radiusM) {
  if (state.alertSilenced) return;
  if (state.voiceCamId !== camId) {
    state.voiceCamId = camId;
    state.voiceLevelsSaid = new Set();
  }
  const levels = [
    { key: "100", at: radiusM },
    { key: "50", at: radiusM * 0.5 },
    { key: "25", at: radiusM * 0.25 },
  ];
  for (const level of levels) {
    if (distanceM <= level.at && !state.voiceLevelsSaid.has(level.key)) {
      state.voiceLevelsSaid.add(level.key);
      speak("Approaching Speed Camera", Math.max(0.5, state.alertVolume));
      break; // one announcement per position update
    }
  }
}

function turnIconForStep(step) {
  const type = (step?.type || "").toLowerCase();
  const mod = (step?.modifier || "").toLowerCase();
  const withTransform = (html, t) =>
    t ? html.replace("<svg ", `<svg style="transform:${t}" `) : html;
  if (type.includes("arrive")) return TURN_SVG.arrive;
  if (type.includes("roundabout") || type.includes("rotary")) return TURN_SVG.roundabout;
  if (mod.includes("uturn")) return TURN_SVG.uturn;
  const flip = mod.includes("left") ? "scaleX(-1) " : "";
  if (mod.includes("slight")) return withTransform(TURN_SVG.straight, `${flip}rotate(40deg)`);
  if (mod.includes("sharp")) return withTransform(TURN_SVG.right, `${flip}rotate(35deg)`);
  if (mod.includes("left") || mod.includes("right")) return withTransform(TURN_SVG.right, flip.trim());
  if (/merge|ramp|fork/.test(type)) return TURN_SVG.merge;
  return TURN_SVG.straight;
}

function updateTurnCard(pos) {
  const steps = state.selectedRoute?.steps;
  const routePts = state.selectedRoute?.points;
  if (!pos || !steps?.length) {
    el.turnCard.classList.add("hidden");
    return;
  }
  const next = nextTurnFromSteps(pos, steps, routePts);
  if (!next) {
    el.turnCard.classList.add("hidden");
    return;
  }
  el.turnCard.classList.remove("hidden");
  el.turnDist.textContent = formatDistance(next.distanceAway);
  el.turnText.textContent = next.instruction || "Continue";
  el.turnIcon.innerHTML = turnIconForStep(next);
}

function startAlertSound() {
  if (state.alertSilenced) return;
  startAlertLoop(state.alertVolume);
}

function stopAlertSound() {
  stopAlertLoop();
}

function applyVolume() {
  if (state.alertSilenced) return;
  // Restart loop so the new volume applies
  stopAlertLoop();
  // Only restart if still inside alert zone
  if (el.app.classList.contains("alerting") && state.alertVolume > 0) {
    startAlertLoop(state.alertVolume);
  }
}

function syncMuteButton(muted) {
  el.alertBanner.classList.toggle("muted-state", muted);
  const btn = document.getElementById("btnStopAlert");
  btn.querySelector("span").textContent = muted ? "Muted" : "Mute";
  btn.setAttribute("aria-label", muted ? "Alert muted" : "Mute alert");
}

function userStopAlert() {
  state.alertSilenced = true;
  stopAlertSound();
  if (window.speechSynthesis) speechSynthesis.cancel();
  nativeStopSpeaking();
  syncMuteButton(true);
  el.hint.textContent = "Alert muted until you leave this camera zone.";
}

function startTracking() {
  if (!navigator.geolocation) {
    setStatus("No GPS in this browser", "err");
    el.hint.textContent =
      "This browser has no GPS. Use HTTPS on a phone, or try Demo from the menu.";
    return;
  }
  if (state.watchId != null) return;
  if (state.demoActive) return;

  setStatus("Finding GPS…", "warn");
  state.gpsError = false;
  state.tracking = true;
  setFollow(true, false);

  const onFix = (fix, speed) => {
      if (state.demoActive) return;
      applyPosition(fix, speed);
      state.gpsError = false;
      const acc = fix.accuracy;
      const weak = acc && acc > 50;
      const offline = navigator.onLine ? "" : " · offline";
      setStatus(
        (acc ? `GPS ±${Math.round(acc)} m` : "GPS live") + offline,
        weak || offline ? "warn" : "ok"
      );
  };
  const onError = (err) => {
      const denied = err.code === 1 || err.code === "NOT_AUTHORIZED";
      // Timeouts while a fix exists are transient — keep showing position
      if (!denied && state.position) {
        setStatus("GPS signal weak", "warn");
        return;
      }
      state.gpsError = true;
      setStatus(denied ? "Location blocked — tap" : "No GPS fix — tap", "err");
      el.hint.textContent = denied
        ? "Location is blocked. Tap the red status to see how to allow it, or try Demo in the menu."
        : "Waiting for GPS. Move to open sky, or try Demo in the menu.";
      if (denied) stopTracking();
  };

  if (isNative) {
    startNativeTracking(onFix, onError);
    return;
  }

  state.watchId = navigator.geolocation.watchPosition(
    (pos) =>
      onFix(
        {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          t: pos.timestamp,
          accuracy: pos.coords.accuracy,
          heading:
            typeof pos.coords.heading === "number" && !Number.isNaN(pos.coords.heading)
              ? pos.coords.heading
              : null,
        },
        pos.coords.speed
      ),
    onError,
    {
      enableHighAccuracy: true,
      maximumAge: 250,
      timeout: 15000,
    }
  );
}

/** Plain-language status for each location problem in the Android app. */
const NATIVE_GPS_MSG = {
  "services-off": ["Phone Location is off — tap", "Turn on Location in your phone's quick settings, then come back."],
  denied: ["Location blocked — tap", "AWAS Alert isn't allowed to use location. Tap the red status to fix it."],
  prompt: ["Location not allowed — tap", "Tap the red status and allow location."],
};

/**
 * Android app: check the phone's Location switch and the permission first, then start the
 * foreground location service. Each failure gets a specific message instead of "Finding GPS…".
 */
async function startNativeTracking(onFix, onError) {
  state.watchId = "native-pending";
  const fail = (key) => {
    state.watchId = null;
    state.tracking = false;
    state.gpsError = true;
    const [status, hint] = NATIVE_GPS_MSG[key];
    setStatus(status, "err");
    el.hint.textContent = hint;
  };

  let st = await locationStatus();
  if (st.state === "prompt") st = await requestLocation();
  if (state.watchId !== "native-pending") return; // stopped meanwhile
  if (NATIVE_GPS_MSG[st.state]) return fail(st.state);
  if (st.state === "approximate") {
    toast("Precise location is off, so camera distances can be wrong. Tap the status to fix it.", { duration: 8000 });
  }

  // Android 13+: the "AWAS Alert is running" notification needs this — but never wait forever
  await Promise.race([nativeNotifyPermission(), new Promise((r) => setTimeout(r, 8000))]);
  if (state.watchId !== "native-pending") return;

  nativeDiag.watcher = "starting";
  let id;
  try {
    id = await startNativeWatch((fix) => onFix(fix, fix.speed), onError);
  } catch (err) {
    nativeDiag.watcher = "failed";
    nativeDiag.lastError = err?.message || String(err);
    onError({ message: nativeDiag.lastError });
    return;
  }
  if (state.watchId !== "native-pending") {
    stopNativeWatch(id);
    return;
  }
  state.watchId = id;
  nativeDiag.watcher = id ? "running" : "no id";
  // Existing users (first-run onboarding asks by itself): ask for "all the time" once tracking runs
  getMeta("onboarded", false).then((done) => done && askAllTheTime(0));

  // Watcher silent after 20 s (indoors, slow first fix): try a one-shot position so the user sees something
  const startedAt = Date.now();
  setTimeout(async () => {
    if (state.watchId !== id || (state.lastFixAt || 0) > startedAt) return;
    nativeDiag.watcher = "running, no fix after 20 s";
    try {
      const fix = await nativeCurrentPosition();
      if (state.watchId === id && !((state.lastFixAt || 0) > startedAt)) onFix(fix, fix.speed);
    } catch (err) {
      nativeDiag.lastError = err?.message || String(err);
      if (!state.position) {
        setStatus("No GPS fix — tap", "err");
        el.hint.textContent = "No GPS signal yet. Go outdoors or near a window. Tap the red status for details.";
      }
    }
  }, 20000);

  // Watchdog: if the background watcher goes quiet (screen off, minimized, Android throttling),
  // ask for one-shot positions meanwhile and, if it stays silent, restart the watcher.
  let busy = false;
  let gapStart = 0;
  const dog = setInterval(async () => {
    if (state.watchId !== id) return clearInterval(dog);
    const quiet = Date.now() - Math.max(state.lastFixAt || 0, startedAt);
    if (quiet < 12000) {
      gapStart = 0;
      return;
    }
    if (!gapStart) {
      gapStart = Date.now();
      nativeDiag.gaps.push(`${new Date().toLocaleTimeString()} fixes stopped (${document.visibilityState})`);
      if (nativeDiag.gaps.length > 8) nativeDiag.gaps.shift();
    }
    if (!busy) {
      busy = true;
      try {
        const fix = await nativeCurrentPosition();
        if (state.watchId === id) onFix(fix, fix.speed);
      } catch (err) {
        nativeDiag.lastError = `quiet ${Math.round(quiet / 1000)} s: ${err?.message || err}`;
      }
      busy = false;
    }
    if (quiet > 40000 && Date.now() - lastWatcherRestart > 90000) {
      lastWatcherRestart = Date.now();
      nativeDiag.gaps.push(`${new Date().toLocaleTimeString()} watcher restarted`);
      stopTracking();
      startTracking();
    }
  }, 5000);
}

let lastWatcherRestart = 0;

function stopTracking() {
  if (state.watchId != null) {
    if (isNative) stopNativeWatch(state.watchId);
    else navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
  }
  state.tracking = false;
}

function demoSpeedMps() {
  return (state.demoSpeedKmh / 3.6);
}

function updateDemoSpeedLabel() {
  el.demoSpeedLabel.textContent = `${Math.round(state.demoSpeedKmh)} km/h`;
}

function setDemoSpeedVisible(on) {
  el.demoSpeedBar.classList.toggle("hidden", !on);
  updateDemoSpeedLabel();
}

function adjustDemoSpeed(deltaKmh) {
  state.demoSpeedKmh = Math.max(20, Math.min(140, state.demoSpeedKmh + deltaKmh));
  updateDemoSpeedLabel();
  setMeta("demoSpeedKmh", state.demoSpeedKmh);
}

function syncDemoButton() {
  if (!el.btnDemo) return;
  if (state.demoActive) {
    el.btnDemo.classList.add("active");
    el.btnDemo.textContent = "Stop demo drive";
  } else {
    el.btnDemo.classList.remove("active");
    el.btnDemo.textContent = "Start demo drive";
  }
}

async function startDemo() {
  stopTracking();
  stopDemo({ resumeGps: false });
  state.alertSilenced = false;
  openDrawer(false);

  if (!state.cameras.length) {
    state.cameras = LPT_CAMERAS.map((c) => ({ ...c }));
    await persistCameras();
  }

  // Prefer current nav path toward destination
  let path = state.selectedRoute?.points;
  if ((!path || path.length < 2) && state.destination) {
    setStatus("Building demo route…", "demo");
    const origin =
      state.position ||
      (path && path[0]) ||
      { lat: LPT_CAMERAS[0].lat, lng: LPT_CAMERAS[0].lng };
    const routes = await loadRouteOptions(origin, state.destination);
    selectRoute(routes[0], { quiet: true });
    path = state.selectedRoute?.points;
  }

  if (!path || path.length < 2) {
    el.hint.textContent =
      "No route set — demo drives toward nearest camera. Set Dest for path demo.";
    startDemoTowardCamera();
    return;
  }

  // Own copy of the path; always start from the beginning toward destination
  state.demoPath = path.map((p) => ({ lat: p.lat, lng: p.lng }));
  state.demoPathIndex = 0;
  state.demoPos = { ...state.demoPath[0] };

  const pos = {
    ...state.demoPos,
    t: Date.now(),
    speed: demoSpeedMps(),
    accuracy: 10,
  };

  resetDirection();
  state.position = null;
  state.demoActive = true;
  syncDemoButton();
  setDemoSpeedVisible(true);
  setStatus("Demo drive", "demo");
  el.hint.textContent =
    "Demo following your selected path. Use − / + to change speed.";
  setFollow(true, false);
  state.map.setView([pos.lat, pos.lng], 14);
  applyPosition(pos, demoSpeedMps());

  const tickMs = 100;
  state.demoTimer = setInterval(() => {
    const poly = state.demoPath;
    if (!poly || poly.length < 2) {
      stopDemo();
      return;
    }
    const stepM = demoSpeedMps() * (tickMs / 1000);
    const advanced = advanceAlongPolyline(
      poly,
      state.demoPathIndex,
      stepM,
      state.demoPos
    );
    if (!advanced) {
      stopDemo();
      return;
    }
    state.demoPathIndex = advanced.index;
    state.demoPos = { ...advanced.pos };
    applyPosition(
      {
        ...advanced.pos,
        t: Date.now(),
        speed: demoSpeedMps(),
        accuracy: 10,
      },
      demoSpeedMps()
    );
    if (advanced.arrived) {
      setStatus("Demo arrived", "demo");
      el.hint.textContent = "Reached destination — open menu to replay Demo.";
      stopDemo();
    }
  }, tickMs);
}

function startDemoTowardCamera() {
  const target = state.cameras[0] || LPT_CAMERAS[0];
  const start = destinationPoint(
    { lat: target.lat, lng: target.lng },
    220,
    2400
  );
  state.demoPos = { lat: start.lat, lng: start.lng };
  state.demoPath = null;
  resetDirection();
  state.position = null;
  state.demoActive = true;
  syncDemoButton();
  setDemoSpeedVisible(true);
  setStatus("Demo drive", "demo");
  setFollow(true, false);
  state.map.setView([start.lat, start.lng], 14);
  applyPosition(
    { ...start, t: Date.now(), speed: demoSpeedMps(), accuracy: 12 },
    demoSpeedMps()
  );

  const tickMs = 100;
  state.demoTimer = setInterval(() => {
    if (!state.demoPos) return;
    const nearest = nearestCamera(state.demoPos, state.cameras);
    if (!nearest) return;
    const brg = bearingDegrees(state.demoPos, nearest.cam);
    const stepM = demoSpeedMps() * (tickMs / 1000);
    state.demoPos = destinationPoint(state.demoPos, brg, stepM);
    applyPosition(
      {
        ...state.demoPos,
        t: Date.now(),
        speed: demoSpeedMps(),
        accuracy: 12,
      },
      demoSpeedMps()
    );
    if (nearest.distance < 40) {
      setStatus("Demo arrived", "demo");
      stopDemo();
    }
  }, tickMs);
}

function stopDemo({ resumeGps = true } = {}) {
  if (state.demoTimer) {
    clearInterval(state.demoTimer);
    state.demoTimer = null;
  }
  const wasDemo = state.demoActive;
  state.demoActive = false;
  state.demoPath = null;
  if (wasDemo) resetDirection();
  setDemoSpeedVisible(false);
  syncDemoButton();
  if (wasDemo && resumeGps) startTracking();
}

async function cacheCurrentRoute() {
  const points =
    state.selectedRoute?.points?.length >= 2
      ? samplePoints(state.selectedRoute.points, 60)
      : state.routePoints;
  if (!points || points.length < 2) return;

  el.cacheProgress.classList.remove("hidden");
  el.cacheStatus.textContent = "Downloading tiles…";
  el.btnCacheRoute.disabled = true;
  try {
    const result = await cacheRouteTiles(points, {
      onProgress: (done, total) => {
        const pct = Math.round((done / total) * 100);
        el.cacheBar.style.width = `${pct}%`;
        el.cacheStatus.textContent = `Caching tiles ${done}/${total} (${pct}%)`;
      },
    });
    await setMeta("route", points);
    await setMeta("cachedAt", Date.now());
    el.cacheStatus.textContent = `Done — ${result.cached} tiles requested. Cameras already stored on-device.`;
    setStatus("Route cached offline", "ok");
  } catch (err) {
    el.cacheStatus.textContent = `Cache failed: ${err.message}`;
  } finally {
    el.btnCacheRoute.disabled = false;
  }
}

function fitCameras() {
  if (!state.cameras.length) return;
  const bounds = L.latLngBounds(state.cameras.map((c) => [c.lat, c.lng]));
  state.map.fitBounds(bounds, fitPadding());
}

function setupInstallPrompt() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    state.deferredInstall = e;
    el.btnInstallMenu.classList.add("install-ready");
    el.installHint.textContent =
      "Ready to install — tap the button above to add AWAS Alert to your home screen.";
  });

  window.addEventListener("appinstalled", () => {
    state.deferredInstall = null;
    el.btnInstallMenu.classList.remove("install-ready");
    el.installHint.textContent = "Installed. Open AWAS Alert from your home screen.";
    setStatus("App installed", "ok");
  });

  const triggerInstall = async () => {
    if (window.matchMedia("(display-mode: standalone)").matches) {
      toast("AWAS Alert is already running as an installed app.");
      return;
    }
    if (state.deferredInstall) {
      state.deferredInstall.prompt();
      const choice = await state.deferredInstall.userChoice;
      state.deferredInstall = null;
      el.btnInstallMenu.classList.remove("install-ready");
      if (choice.outcome === "accepted") setStatus("Installing…");
      return;
    }
    infoSheet({
      title: "Install AWAS Alert",
      html: `<p class="modal-text">The browser hasn't offered installation yet.</p>
        <ol>
          <li>Open this site over HTTPS (the GitHub Pages link).</li>
          <li>Android Chrome: menu ⋮ → <strong>Install app</strong> / <strong>Add to Home screen</strong>.</li>
          <li>iPhone Safari: Share → <strong>Add to Home Screen</strong>.</li>
        </ol>`,
    });
  };

  el.btnInstallMenu.addEventListener("click", triggerInstall);

  if (window.matchMedia("(display-mode: standalone)").matches) {
    el.btnInstallMenu.classList.remove("install-ready");
    el.installHint.textContent = "Running as installed app.";
  }
}

async function runDestinationSearch(query) {
  el.searchResults.innerHTML = '<li class="muted">Searching…</li>';
  el.recentBlock.classList.add("hidden");
  try {
    const results = await searchPlaces(query);
    el.searchResults.innerHTML = "";
    if (!results.length) {
      el.searchResults.innerHTML =
        '<li class="muted">No places found. Try another name, a recent place, or tap the map.</li>';
      renderRecentSearches();
      return;
    }
    for (const place of results) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = place.name;
      btn.addEventListener("click", async () => {
        openSearch(false);
        state.destMode = false;
        el.btnDest.classList.remove("active");
        await setDestination({
          lat: place.lat,
          lng: place.lng,
          name: place.name,
        });
      });
      li.appendChild(btn);
      el.searchResults.appendChild(li);
    }
  } catch (err) {
    el.searchResults.innerHTML = `<li class="muted">Search failed: ${escapeHtml(err.message)}</li>`;
    renderRecentSearches();
  }
}

function isNightNow() {
  const h = new Date().getHours();
  return h >= 19 || h < 7;
}

function applyMapTheme() {
  const mode = state.mapTheme;
  const dark =
    mode === "dark" ||
    (mode === "auto" &&
      (isNightNow() || window.matchMedia?.("(prefers-color-scheme: dark)").matches));
  el.app.classList.toggle("map-dark", !!dark);
}

function wireUi() {
  document.getElementById("btnMenu").addEventListener("click", () => openDrawer(true));
  document.getElementById("btnCloseDrawer").addEventListener("click", () => openDrawer(false));
  el.scrim.addEventListener("click", () => openDrawer(false));

  el.btnFollow.addEventListener("click", () => {
    endBrowse({ follow: false });
    centerOnCar();
  });
  el.btnCamPrev.addEventListener("click", () => browseStep(-1));
  el.btnCamNext.addEventListener("click", () => browseStep(1));
  el.btnCamLive.addEventListener("click", () => endBrowse());
  el.btnMinimize.addEventListener("click", minimizeApp);
  document.getElementById("btnGetApk").addEventListener("click", downloadApk);
  document.getElementById("btnGetApkDrive").addEventListener("click", downloadApk);
  document.getElementById("btnMinimizeMenu").addEventListener("click", () => {
    openDrawer(false);
    minimizeApp();
  });
  el.btnHeading.addEventListener("click", () => setHeadingUp(!state.headingUp));

  el.btnDest.addEventListener("click", () => setDestMode(!state.destMode));
  el.btnRoutes.addEventListener("click", () => openRoutesPanel());
  document.getElementById("btnRoutesMenu").addEventListener("click", () => {
    openDrawer(false);
    openRoutesPanel();
  });
  document.getElementById("btnSetDest").addEventListener("click", () => {
    openDrawer(false);
    setDestMode(true);
  });
  document.getElementById("btnCloseSearch").addEventListener("click", () => setDestMode(false));
  el.searchForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    runDestinationSearch(el.searchInput.value);
  });
  document.getElementById("btnClearRecent").addEventListener("click", async () => {
    state.recentSearches = [];
    await setMeta("recentSearches", []);
    renderRecentSearches();
  });

  document.getElementById("btnClearNav").addEventListener("click", clearNavigation);
  document.getElementById("btnCloseRoutes").addEventListener("click", () => {
    closeRoutePicker();
    // Restore committed route styling if any
    if (state.navLine) state.navLine.setStyle({ opacity: 0.9, weight: 5 });
    clearAltLayers();
    el.hint.textContent = state.selectedRoute
      ? "Kept current route. Tap Route anytime to change."
      : "No route confirmed yet.";
  });
  el.btnConfirmRoute.addEventListener("click", () => confirmPendingRoute());

  document.getElementById("btnStopAlert").addEventListener("click", userStopAlert);
  document.getElementById("btnStopAlertMenu").addEventListener("click", userStopAlert);

  const endDemo = () => {
    stopDemo();
    stopAlertSound();
    state.position = null;
    setAlertState(null);
    updateHud();
    setStatus("Demo stopped", "info");
    el.hint.textContent = "Demo stopped. Waiting for real GPS.";
  };
  el.btnDemo.addEventListener("click", () => {
    if (state.demoActive) endDemo();
    else startDemo();
  });
  document.getElementById("btnStopDemo").addEventListener("click", endDemo);

  el.statusPill.addEventListener("click", () => {
    if (state.gpsError) {
      showGpsHelp();
      return;
    }
    if (state.position) centerOnCar();
  });

  el.btnCamsAhead.addEventListener("click", () => {
    openDrawer(true, "drive");
    // Scroll only the drawer (scrollIntoView would also shift the page while it slides in)
    el.drawer.scrollTo({ top: el.routeCamSection.offsetTop - 8, behavior: "smooth" });
    el.routeCamSection.classList.remove("flash");
    void el.routeCamSection.offsetWidth;
    el.routeCamSection.classList.add("flash");
  });

  el.defaultLimit.addEventListener("change", () => {
    const v = Number(el.defaultLimit.value);
    state.defaultLimitKmh = Number.isFinite(v) && v > 0 ? v : 0;
    setMeta("defaultLimitKmh", state.defaultLimitKmh);
    updateHud();
  });

  const liteBox = document.getElementById("liteMap");
  liteBox.checked = LITE_MAP;
  liteBox.addEventListener("change", () => {
    try {
      localStorage.setItem("awas.lite", liteBox.checked ? "1" : "0");
    } catch {
      /* ignore */
    }
    toast("Restarting the map…");
    setTimeout(() => location.reload(), 600);
  });
  el.mapTheme.addEventListener("change", () => {
    state.mapTheme = el.mapTheme.value;
    setMeta("mapTheme", state.mapTheme);
    applyMapTheme();
  });

  document.getElementById("btnSpeedDown").addEventListener("click", () => {
    adjustDemoSpeed(-10);
  });
  document.getElementById("btnSpeedUp").addEventListener("click", () => {
    adjustDemoSpeed(10);
  });

  document.getElementById("btnAddHere").addEventListener("click", () => {
    const place = state.position;
    if (!place) {
      toast("No GPS fix yet — allow location, or use Add on map.");
      return;
    }
    openDrawer(false);
    openCameraEditor(null, { lat: place.lat, lng: place.lng });
  });
  document.getElementById("btnAddOnMap").addEventListener("click", () => setAddCamMode(true));
  document.getElementById("btnCancelAddCam").addEventListener("click", () => setAddCamMode(false));

  document.getElementById("btnResetCams").addEventListener("click", async () => {
    const ok = await confirmSheet({
      title: "Reset camera list?",
      message: `This replaces all ${state.cameras.length} cameras with the built-in LPT1/LPT2 list. You can undo right after.`,
      okLabel: "Reset list",
      danger: true,
    });
    if (!ok) return;
    await replaceCameras(LPT_CAMERAS.map((c) => ({ ...c })), "Camera list reset");
    await setMeta("cameraSeedVersion", CAMERA_SEED_VERSION);
    fitCameras();
  });

  document.getElementById("btnClearCams").addEventListener("click", async () => {
    const ok = await confirmSheet({
      title: "Remove all cameras?",
      message: `All ${state.cameras.length} cameras will be removed and no alerts will play. You can undo right after.`,
      okLabel: "Remove all",
      danger: true,
    });
    if (!ok) return;
    await replaceCameras([], "All cameras removed");
  });

  document.getElementById("btnTestSound").addEventListener("click", testAlertSound);
  document.getElementById("btnReplayIntro").addEventListener("click", () => {
    openDrawer(false);
    runOnboarding({ replay: true });
  });
  setupTabs();

  // Esc closes the topmost panel (sheets handle their own Esc)
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || isSheetOpen()) return;
    closeTopPanel();
  });

  el.alertRadiusKm.addEventListener("change", () => {
    const km = Number(el.alertRadiusKm.value) || DEFAULT_ALERT_KM;
    state.alertRadiusM = km * 1000;
    setMeta("alertRadiusKm", km);
    updateHud();
  });

  el.alertVolume.addEventListener("input", () => {
    const pct = Number(el.alertVolume.value);
    state.alertVolume = pct / 100;
    el.volumeLabel.textContent = `${pct}%`;
    applyVolume();
    setMeta("alertVolume", pct);
    if (pct === 0) stopAlertSound();
  });

  el.routeMode.addEventListener("change", () => {
    if (el.routeMode.checked) {
      setDestMode(false);
      el.hint.textContent = "Manual corridor: tap start, then end on the map.";
    } else {
      el.hint.textContent =
        "GPS tracks automatically. Tap Search for a destination.";
    }
  });

  document.getElementById("btnClearRoute").addEventListener("click", () => {
    state.routePoints = [];
    drawCorridor();
    setMeta("route", []);
  });

  el.btnCacheRoute.addEventListener("click", cacheCurrentRoute);
  setupInstallPrompt();

  document.getElementById("btnExport").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state.cameras, null, 2)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "awas-cameras.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  document.getElementById("btnImport").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data)) throw new Error("Expected a JSON array");
      const before = state.cameras.length;
      for (const item of data) {
        if (typeof item.lat !== "number" || typeof item.lng !== "number") continue;
        state.cameras.push({
          id: item.id || uid(),
          name: item.name || "AWAS",
          lat: item.lat,
          lng: item.lng,
          note: item.note || "Imported",
          ...(Number.isFinite(Number(item.limit)) && Number(item.limit) > 0
            ? { limit: Number(item.limit) }
            : {}),
        });
      }
      const map = new Map(state.cameras.map((c) => [c.id, c]));
      state.cameras = [...map.values()];
      await persistCameras();
      updateHud();
      const added = state.cameras.length - before;
      toast(added ? `Imported ${added} camera${added === 1 ? "" : "s"}` : "No new cameras in that file");
    } catch (err) {
      toast(`Import failed: ${err.message}`, { duration: 7000 });
    }
    ev.target.value = "";
  });
}

async function boot() {
  setupLayoutVars();
  initMap();
  startOrientationLoop();
  wireUi();
  registerServiceWorker();
  setFollow(true, false);

  const seedVer = await getMeta("cameraSeedVersion", null);
  try {
    state.cameras = await loadCameras();
  } catch {
    state.cameras = [];
  }
  if (seedVer !== CAMERA_SEED_VERSION || !state.cameras.length) {
    state.cameras = LPT_CAMERAS.map((c) => ({ ...c }));
    await saveCameras(state.cameras);
    await setMeta("cameraSeedVersion", CAMERA_SEED_VERSION);
  }
  renderCameras();
  fitCameras();

  let radiusKm = await getMeta("alertRadiusKm", DEFAULT_ALERT_KM);
  const migrated = await getMeta("alertRadiusMigratedV2", false);
  if (!migrated && Number(radiusKm) === 1) {
    radiusKm = DEFAULT_ALERT_KM;
    await setMeta("alertRadiusKm", radiusKm);
  }
  await setMeta("alertRadiusMigratedV2", true);
  el.alertRadiusKm.value = radiusKm;
  state.alertRadiusM = Number(radiusKm) * 1000;

  let vol = await getMeta("alertVolume", 100);
  // v1.1: the alert was too quiet, so start everyone (except muted) at full once
  if (!(await getMeta("alertVolumeMigratedV2", false))) {
    if (Number(vol) > 0) vol = 100;
    await setMeta("alertVolume", vol);
    await setMeta("alertVolumeMigratedV2", true);
  }
  el.alertVolume.value = vol;
  state.alertVolume = Number(vol) / 100;
  el.volumeLabel.textContent = `${vol}%`;

  const limitKmh = await getMeta("defaultLimitKmh", DEFAULT_LIMIT_KMH);
  state.defaultLimitKmh = Number(limitKmh) || 0;
  el.defaultLimit.value = state.defaultLimitKmh || "";

  state.mapTheme = await getMeta("mapTheme", "auto");
  el.mapTheme.value = state.mapTheme;
  applyMapTheme();
  setInterval(applyMapTheme, 5 * 60 * 1000);
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", applyMapTheme);

  const demoKmh = await getMeta("demoSpeedKmh", DEFAULT_DEMO_KMH);
  state.demoSpeedKmh = Number(demoKmh) || DEFAULT_DEMO_KMH;
  updateDemoSpeedLabel();

  const recent = await getMeta("recentSearches", []);
  state.recentSearches = Array.isArray(recent) ? recent : [];

  const headingUp = await getMeta("headingUp", false);
  setHeadingUp(!!headingUp);

  const route = await getMeta("route", []);
  if (Array.isArray(route) && route.length) {
    state.routePoints = route;
    drawCorridor(false);
  }

  const dest = await getMeta("destination", null);
  const savedRoute = await getMeta("selectedRoute", null);
  if (dest && savedRoute?.points?.length) {
    state.destination = dest;
    state.destMarker = L.marker([dest.lat, dest.lng], { icon: destIcon() }).addTo(
      state.map
    );
    state.selectedRoute = {
      ...savedRoute,
      points: savedRoute.points,
    };
    const latlngs = savedRoute.points.map((p) => [p.lat, p.lng]);
    state.navLine = L.polyline(latlngs, {
      color: "#38bdf8",
      weight: 5,
      opacity: 0.9,
    }).addTo(state.map);
    el.navInfo.textContent = savedRoute.summary || "Saved route";
    el.btnCacheRoute.disabled = false;
  }
  renderRouteCameras();

  updateHud();
  window.addEventListener("offline", () => {
    if (!state.gpsError) setStatus("Offline · using cached map", "warn");
  });

  selectTab(await getMeta("drawerTab", "drive"));

  // First run: explain before the browser's location prompt appears
  const onboarded = await getMeta("onboarded", false);
  if (onboarded) startTracking();
  else runOnboarding();
  setupWakeLock();
  setupBackButton();
  if (!isNative) {
    setupBackgroundWatch();
    prepareMini();
  }
  warmUpSpeech();
  if (isNative) {
    // Floating window (Android Picture-in-Picture): swap the map UI for the mini dashboard
    onMiniWindowChange((active) => {
      document.documentElement.classList.toggle("mini-window", active);
      showMiniOverlay(active);
    });
    const autoFloat = document.getElementById("autoFloat");
    setupUpdateCheck();
    autoFloat.checked = await getMeta("autoFloat", true);
    setAutoMiniWindow(autoFloat.checked);
    autoFloat.addEventListener("change", () => {
      setMeta("autoFloat", autoFloat.checked);
      setAutoMiniWindow(autoFloat.checked);
    });

    // Back from Android Settings (or anywhere): if GPS was blocked or stopped, try again
    onAppResume(async () => {
      if (state.demoActive || isSheetOpen()) return;
      if (!(state.gpsError || state.watchId == null)) return;
      const st = await locationStatus();
      if (st.state === "granted" || st.state === "approximate") {
        stopTracking();
        startTracking();
      } else if (NATIVE_GPS_MSG[st.state]) {
        setStatus(NATIVE_GPS_MSG[st.state][0], "err");
        el.hint.textContent = NATIVE_GPS_MSG[st.state][1];
      }
    });
  }
}

/** Keep the web app open on Android/browser Back — close panels first, never exit. */
function setupBackButton() {
  const pushGuard = () => {
    try {
      history.pushState({ awas: true }, "", location.href);
    } catch {
      /* ignore */
    }
  };
  pushGuard();
  pushGuard();

  window.addEventListener("popstate", () => {
    // Re-arm so the next Back also stays in-app
    pushGuard();
    const ev = new Event("awas:back", { cancelable: true });
    window.dispatchEvent(ev); // open sheets close themselves
    if (ev.defaultPrevented) return;
    if (closeTopPanel()) return;
    // Nothing to close — stay on the map (do not leave the app)
    el.hint.textContent = "Press Home to leave the app.";
  });
}

/** Close drawer / search / route sheet / add mode. Returns true if something closed. */
function closeTopPanel() {
  if (isDrawerOpen()) {
    openDrawer(false);
    return true;
  }
  if (state.addingCam) {
    setAddCamMode(false);
    return true;
  }
  if (!el.searchPanel.classList.contains("hidden")) {
    setDestMode(false);
    return true;
  }
  if (!el.routePicker.classList.contains("hidden")) {
    closeRoutePicker();
    if (state.navLine) state.navLine.setStyle({ opacity: 0.9, weight: 5 });
    clearAltLayers();
    return true;
  }
  return false;
}

function testAlertSound() {
  playAlertChirp(Math.max(0.3, state.alertVolume));
  setTimeout(() => speak("Approaching Speed Camera", Math.max(0.5, state.alertVolume)), 350);
}

/** Advice per location state in the Android app (also used by onboarding). */
const NATIVE_LOC_TIPS = {
  granted: "✓ Location is allowed.",
  approximate: "Location is allowed, but <strong>Precise location is off</strong>, so camera distances can be off by kilometres. Open settings → <em>Permissions → Location</em> → turn on <em>Use precise location</em>.",
  denied: "Location is blocked for AWAS Alert. Open settings → <em>Permissions → Location</em> → choose <em>Allow only while using the app</em> (or <em>Allow all the time</em>) and turn on <em>Use precise location</em>. Then come back.",
  prompt: "AWAS Alert hasn't been allowed to use your location yet.",
  "services-off": "Your phone's <strong>Location</strong> is switched off. Swipe down from the top of the screen and turn on <em>Location</em>, then come back.",
  error: "Android couldn't report the location permission.",
  unsupported: "This build of the app can't reach its location plugin. Please download the latest version.",
};

function nativeDiagHtml(st) {
  const d = nativeDiag;
  const ago = state.lastFixAt ? `${Math.round((Date.now() - state.lastFixAt) / 1000)} s ago` : "never";
  return `<details class="diag"><summary>Details for support</summary><pre>permission: ${escapeHtml(st.state)}${st.detail ? ` (${escapeHtml(st.detail)})` : ""}
watcher: ${escapeHtml(d.watcher)}
fixes: ${d.fixes} · last fix: ${ago}
last error: ${escapeHtml(d.lastError || "none")}
gaps: ${escapeHtml(d.gaps.join(" | ") || "none")}
plugins: ${escapeHtml(d.plugins.join(", ") || "none")}</pre></details>`;
}

async function showGpsHelp() {
  if (isNative) {
    const st = await locationStatus();
    const action =
      st.state === "prompt" ? { label: "Allow location", value: "allow", kind: "primary" }
      : st.state === "denied" || st.state === "approximate" ? { label: "Open settings", value: "settings", kind: "primary" }
      : { label: "Try again", value: "retry", kind: "primary" };
    const c = await showSheet({
      title: st.state === "granted" ? "Waiting for GPS" : "Location is needed",
      body: `<p class="modal-text">${NATIVE_LOC_TIPS[st.state] || NATIVE_LOC_TIPS.error}</p>
        ${st.state === "granted" ? '<p class="modal-text">If it still says "Finding GPS", go outdoors or near a window — the first fix can take a minute.</p>' : ""}
        ${nativeDiagHtml(st)}`,
      actions: [{ label: "Close", value: null, kind: "ghost" }, action],
      dismissValue: null,
    });
    if (c === "settings") {
      openNativeSettings(); // tracking restarts by itself when the app comes back
    } else if (c === "allow" || c === "retry") {
      if (c === "allow") await requestLocation();
      stopTracking();
      startTracking();
    }
    return;
  }
  const choice = await showSheet({
    title: "Location is needed",
    body: `<p class="modal-text">AWAS Alert uses your GPS position to warn you before each camera. Nothing leaves your phone.</p>
      <ul>
        <li><strong>Android Chrome:</strong> tap the icon left of the address bar → Permissions → Location → Allow.</li>
        <li><strong>iPhone:</strong> Settings → Privacy → Location Services → Safari Websites → While Using.</li>
        <li>The site must be opened over HTTPS (the GitHub Pages link).</li>
      </ul>`,
    actions: [
      { label: "Try demo", value: "demo", kind: "ghost" },
      { label: "Try again", value: "retry", kind: "primary" },
    ],
    dismissValue: null,
  });
  if (choice === "retry") {
    stopTracking();
    startTracking();
  } else if (choice === "demo") {
    startDemo();
  }
}

/* ---------- First-run walkthrough ---------- */

const ONBOARD_ICONS = {
  logo: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="13" height="10" rx="2"/><path d="M16 10.5l5-2.5v8l-5-2.5"/><circle cx="9.5" cy="12" r="2.2"/></svg>',
  pin: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/></svg>',
  float: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="11.5" width="7" height="5.5" rx="1" class="fill"/></svg>',
  sound: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
};

function onboardDots(i, n) {
  return `<div class="onboard-dots" aria-hidden="true">${Array.from({ length: n }, (_, k) => `<span class="${k === i ? "on" : ""}"></span>`).join("")}</div>`;
}

async function runOnboarding({ replay = false } = {}) {
  const N = 4;
  // 1 — what & safety
  let r = await showSheet({
    title: "Welcome to AWAS Alert",
    body: `<div class="onboard-step">
        <div class="onboard-art red">${ONBOARD_ICONS.logo}</div>
        <p class="modal-text">Get a sound, voice and on-screen warning before each AWAS speed camera on your route — like a lightweight Waze for LPT1/LPT2.</p>
        <p class="modal-text"><strong>Set it up before you drive.</strong> Don't touch the phone while driving. Camera positions are user-supplied, not official.</p>
        ${onboardDots(0, N)}
      </div>`,
    actions: [
      { label: "Skip", value: "skip", kind: "ghost" },
      { label: "Next", value: "next", kind: "primary" },
    ],
    dismissValue: "skip",
  });
  if (r === "skip") return finishOnboarding(replay);

  // 2 — location
  r = await showSheet({
    title: "Allow location",
    body: `<div class="onboard-step">
        <div class="onboard-art">${ONBOARD_ICONS.pin}</div>
        <p class="modal-text">Your position is used on this device only, to measure the distance to the next camera. ${isNative
          ? "Android will ask for <strong>location</strong> and <strong>notifications</strong> next — allow both, so the app can keep watching while you use Waze."
          : "The browser will ask for permission next."}</p>
        ${onboardDots(1, N)}
      </div>`,
    actions: [
      { label: "Not now", value: "later", kind: "ghost" },
      { label: "Allow location", value: "allow", kind: "primary" },
    ],
    dismissValue: "later",
  });
  let allowGps = r === "allow";
  if (isNative && allowGps) allowGps = await nativeLocationOnboarding(N);
  if (allowGps) startTracking();

  // 3 — sound check (also unlocks audio on iOS/Android)
  r = await showSheet({
    title: "Sound check",
    body: `<div class="onboard-step">
        <div class="onboard-art amber">${ONBOARD_ICONS.sound}</div>
        <p class="modal-text">Alerts are a loud beep plus a voice prompt. They turn your music down for a moment instead of stopping it. Play a test and set your phone or car volume so you can hear it.</p>
        <button type="button" class="btn" data-test-sound>▶ Play test alert</button>
        ${onboardDots(2, N)}
      </div>`,
    onOpen: (root) => {
      root.querySelector("[data-test-sound]").addEventListener("click", testAlertSound);
    },
    actions: [{ label: "Next", value: "next", kind: "primary" }],
    dismissValue: "next",
  });

  // 4 — running behind Waze / Google Maps
  const canNotify = !isNative && "Notification" in window && Notification.permission === "default";
  const wazeText = isNative
    ? `<p class="modal-text">Want Waze or Google Maps on the main screen? Tap <strong>Minimize</strong> <span class="kbd-ico" aria-hidden="true">${ONBOARD_ICONS.float}</span> on the map, or just press Home. AWAS Alert becomes a small <strong>floating window</strong> over Waze with your speed and the next camera, and speaks each warning over Waze and your music.</p>
       <p class="modal-text muted">Drag the window anywhere, tap it to open the app again. Closing it is fine too — the <em>"AWAS Alert is running"</em> notification shows it's still watching, even with the screen off. Some phones (Xiaomi, Oppo, Vivo…) also need Battery → <em>No restrictions</em> for AWAS Alert.</p>`
    : `<p class="modal-text">Want Waze or Google Maps on the main screen? Tap <strong>Minimize</strong> <span class="kbd-ico" aria-hidden="true">${ONBOARD_ICONS.float}</span> on the map. AWAS Alert shrinks into a small floating window with your speed and the next camera.</p>
       <p class="modal-text muted">Phones pause GPS for web pages that aren't on screen, so the floating window and switching apps can stop alerts. ${isAndroidBrowser
         ? "For reliable alerts behind Waze, <strong>install the Android app</strong>."
         : "Keep the app on screen, or use split screen."}</p>
       ${isAndroidBrowser ? '<button type="button" class="btn primary" data-apk>Download Android app</button>' : ""}`;
  r = await showSheet({
    title: "Use it with Waze",
    body: `<div class="onboard-step">
        <div class="onboard-art">${ONBOARD_ICONS.float}</div>
        ${wazeText}
        ${canNotify ? '<button type="button" class="btn" data-notify>Also allow alert notifications</button>' : ""}
        ${onboardDots(3, N)}
      </div>`,
    onOpen: (root) => {
      root.querySelector("[data-apk]")?.addEventListener("click", downloadApk);
      root.querySelector("[data-notify]")?.addEventListener("click", async (ev) => {
        const b = ev.currentTarget;
        const res = await Notification.requestPermission().catch(() => "denied");
        b.disabled = true;
        b.textContent = res === "granted" ? "✓ Notifications on" : "Notifications blocked";
      });
    },
    actions: [
      { label: "Try demo drive", value: "demo", kind: "ghost" },
      { label: "Start", value: "done", kind: "primary" },
    ],
    dismissValue: "done",
  });
  await finishOnboarding(replay, allowGps);
  if (r === "demo") startDemo();
}

/**
 * Android: ask for "Allow all the time" location, so alerts work with the screen off or another app open.
 * Asked at most 3 times (then the user can still change it in Settings).
 */
async function askAllTheTime(N = 4) {
  if (!isNative || (await backgroundLocationGranted())) return;
  const asks = (await getMeta("bgAsks", 0)) || 0;
  if (asks >= 3) return;
  await setMeta("bgAsks", asks + 1);
  const c = await showSheet({
    title: "Allow location all the time",
    body: `<div class="onboard-step">
        <div class="onboard-art">${ONBOARD_ICONS.pin}</div>
        <p class="modal-text">To warn you while Waze or Google Maps is on screen, or the phone is locked, AWAS Alert needs location <strong>"Allow all the time"</strong>.</p>
        <p class="modal-text">Tap <strong>Open settings</strong>, choose <strong>Location</strong>, then <strong>Allow all the time</strong>. Your position never leaves the phone.</p>
        ${N ? onboardDots(1, N) : ""}
      </div>`,
    actions: [
      { label: "Not now", value: "later", kind: "ghost" },
      { label: "Open settings", value: "allow", kind: "primary" },
    ],
    dismissValue: "later",
  });
  if (c === "allow") await requestBackgroundLocation();
}

/**
 * Android app: keep helping until location is really usable (permission, precise, Location switch).
 * @returns {Promise<boolean>} true to start tracking
 */
async function nativeLocationOnboarding(N) {
  for (let guard = 0; guard < 12; guard++) {
    let st = await locationStatus();
    if (st.state === "prompt") st = await requestLocation(); // Android's own dialog
    if (st.state === "granted") {
      await askAllTheTime(N);
      return true;
    }
    const actions =
      st.state === "approximate"
        ? [
            { label: "Continue anyway", value: "go", kind: "ghost" },
            { label: "Open settings", value: "settings", kind: "primary" },
          ]
        : st.state === "denied"
          ? [
              { label: "Skip", value: "skip", kind: "ghost" },
              { label: "Check again", value: "check", kind: "ghost" },
              { label: "Open settings", value: "settings", kind: "primary" },
            ]
          : [
              { label: "Skip", value: "skip", kind: "ghost" },
              { label: "Check again", value: "check", kind: "primary" },
            ];
    const c = await showSheet({
      title: st.state === "approximate" ? "Turn on precise location" : "Location is still off",
      body: `<div class="onboard-step">
          <div class="onboard-art">${ONBOARD_ICONS.pin}</div>
          <p class="modal-text">${NATIVE_LOC_TIPS[st.state] || NATIVE_LOC_TIPS.error}</p>
          ${onboardDots(1, N)}
        </div>`,
      actions,
      dismissValue: "skip",
    });
    if (c === "skip") return false;
    if (c === "go") return true;
    if (c === "settings") {
      openNativeSettings();
      await new Promise((res) => {
        // Wait until the user comes back from Settings, then check again
        const back = () => {
          if (document.visibilityState === "visible") {
            document.removeEventListener("visibilitychange", back);
            res();
          }
        };
        document.addEventListener("visibilitychange", back);
        setTimeout(() => {
          document.removeEventListener("visibilitychange", back);
          res();
        }, 120000);
      });
    }
  }
  return false;
}

async function finishOnboarding(replay, startGps = true) {
  await setMeta("onboarded", true);
  if (replay || state.watchId != null || state.demoActive || state.gpsError) return;
  if (startGps) {
    startTracking();
  } else {
    state.gpsError = true;
    setStatus("Location off — tap", "err");
    el.hint.textContent = "Location is off. Tap the red status to turn it on, or try Demo in the menu.";
  }
}

boot();
