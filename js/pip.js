/**
 * "Minimize": a floating mini dashboard in Picture-in-Picture.
 *
 * Phones stop a hidden web page's GPS, so the app cannot simply run behind Waze.
 * A Picture-in-Picture window keeps the page alive and on screen as a small
 * floating tile over other apps. The tile is a muted <video> fed by a <canvas>
 * we draw on, so it never takes audio focus from music or navigation apps.
 */

const W = 480;
const H = 270;

let canvas = null;
let ctx = null;
let video = null;
let snap = null;
let tick = null;
let active = false;
let onLeaveCb = null;

const canCapture = () =>
  typeof HTMLCanvasElement !== "undefined" && "captureStream" in HTMLCanvasElement.prototype;

export function miniSupported() {
  if (!canCapture()) return false;
  if (document.pictureInPictureEnabled) return true;
  // Safari (iOS / macOS)
  return typeof HTMLVideoElement !== "undefined" &&
    "webkitSupportsPresentationMode" in HTMLVideoElement.prototype;
}

export function isMiniActive() {
  return active;
}

function ensureCanvas() {
  if (canvas) return;
  canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  ctx = canvas.getContext("2d");
  draw();
}

function ensure() {
  if (video) return;
  ensureCanvas();

  video = document.createElement("video");
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  video.setAttribute("muted", "");
  video.setAttribute("aria-hidden", "true");
  video.srcObject = canvas.captureStream(4);
  // Must be in the DOM for Safari; kept invisible
  Object.assign(video.style, {
    position: "fixed", left: "0", bottom: "0", width: "2px", height: "2px",
    opacity: "0", pointerEvents: "none", zIndex: "-1",
  });
  document.body.appendChild(video);

  const left = () => {
    if (!active) return;
    active = false;
    clearInterval(tick);
    tick = null;
    onLeaveCb?.();
  };
  video.addEventListener("leavepictureinpicture", left);
  video.addEventListener("webkitpresentationmodechanged", () => {
    if (video.webkitPresentationMode !== "picture-in-picture") left();
  });
  // The PiP window has a pause button: a paused tile would freeze, so keep it playing
  video.addEventListener("pause", () => {
    if (active) video.play().catch(() => {});
  });
}

/** Start the (invisible) video early, so Minimize can open PiP straight from the tap. */
export function prepareMini() {
  if (!miniSupported()) return;
  ensure();
  video.play().catch(() => {});
}

/**
 * Open the floating window. Call from a click handler.
 * @returns {Promise<boolean>} true when PiP opened
 */
export async function enterMini(onLeave) {
  if (!miniSupported()) return false;
  ensure();
  onLeaveCb = onLeave;
  draw();
  try {
    if (video.paused) await video.play();
    if (video.requestPictureInPicture) {
      await video.requestPictureInPicture();
    } else if (video.webkitSetPresentationMode) {
      video.webkitSetPresentationMode("picture-in-picture");
    } else {
      return false;
    }
  } catch (err) {
    console.warn("Picture-in-Picture failed", err);
    return false;
  }
  active = true;
  clearInterval(tick);
  // Redraw every second: keeps the stream fresh and shows a stale-GPS warning
  tick = setInterval(draw, 1000);
  return true;
}

/* ---------- Android app: the whole app floats (Picture-in-Picture) ---------- */

let overlay = null;
let overlayTick = null;

/**
 * Show / hide the mini dashboard as a full-window layer. Used while the Android app
 * is in its floating window, where the normal map UI would be far too small.
 */
export function showMiniOverlay(on) {
  if (on) {
    ensureCanvas();
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.className = "mini-overlay";
      overlay.setAttribute("aria-hidden", "true");
    }
    overlay.appendChild(canvas);
    document.body.appendChild(overlay);
    draw();
    clearInterval(overlayTick);
    overlayTick = setInterval(draw, 1000);
  } else {
    clearInterval(overlayTick);
    overlayTick = null;
    overlay?.remove();
  }
}

export async function exitMini() {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else if (video?.webkitPresentationMode === "picture-in-picture") video.webkitSetPresentationMode("inline");
  } catch {
    /* ignore */
  }
}

/**
 * Latest driving state.
 * @param {{speedKmh:number|null, limitKmh:number|null, limitAssumed?:boolean, distM:number|null,
 *          camName?:string, alerting:boolean, status?:string, fixAt?:number}} s
 */
export function updateMini(s) {
  snap = s;
  if (ctx) draw();
}

/* ---------- drawing ---------- */

function fmtDist(m) {
  if (m == null) return "—";
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

function draw() {
  if (!ctx) return;
  const s = snap || {};
  const stale = s.fixAt && Date.now() - s.fixAt > 10000;
  const alerting = !!s.alerting && !stale;

  // Background
  if (alerting) {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#b91c1c");
    g.addColorStop(1, "#7f1d1d");
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = "#0b1220";
  }
  ctx.fillRect(0, 0, W, H);

  ctx.textBaseline = "alphabetic";
  const font = (px, weight = 800) => `${weight} ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;

  // Speed
  const over = s.speedKmh != null && s.limitKmh && s.speedKmh > s.limitKmh;
  ctx.fillStyle = over && !alerting ? "#f87171" : "#ffffff";
  ctx.font = font(118);
  ctx.textAlign = "left";
  const speedTxt = s.speedKmh == null ? "—" : String(s.speedKmh);
  ctx.fillText(speedTxt, 26, 128);
  ctx.font = font(26, 700);
  ctx.fillStyle = alerting ? "#fecaca" : "#94a3b8";
  ctx.fillText("km/h", 30, 162);

  // Limit sign
  const cx = W - 92;
  const cy = 96;
  ctx.beginPath();
  ctx.arc(cx, cy, 66, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 13;
  ctx.strokeStyle = s.limitKmh ? "#dc2626" : "#64748b";
  ctx.stroke();
  ctx.fillStyle = "#0f172a";
  ctx.textAlign = "center";
  ctx.font = font(s.limitKmh && s.limitKmh >= 100 ? 52 : 58);
  ctx.fillText(s.limitKmh ? String(s.limitKmh) : "—", cx, cy + 20);
  if (s.limitKmh && s.limitAssumed) {
    ctx.font = font(18, 700);
    ctx.fillStyle = alerting ? "#fecaca" : "#94a3b8";
    ctx.fillText("est.", cx, cy + 90);
  }

  // Bottom band
  ctx.fillStyle = alerting ? "rgba(0,0,0,0.28)" : "#111a2e";
  ctx.fillRect(0, H - 78, W, 78);
  ctx.textAlign = "left";
  let line;
  if (stale) {
    ctx.fillStyle = "#fbbf24";
    line = "GPS paused — tap to open app";
  } else if (alerting) {
    ctx.fillStyle = "#ffffff";
    line = `SPEED CAMERA · ${fmtDist(s.distM)}`;
  } else if (s.distM != null) {
    ctx.fillStyle = "#e2e8f0";
    line = `Next camera ${fmtDist(s.distM)}`;
  } else {
    ctx.fillStyle = "#94a3b8";
    line = s.status || "Waiting for GPS…";
  }
  ctx.font = font(alerting ? 38 : 32);
  ctx.fillText(line, 24, H - 28, W - 48);
}
