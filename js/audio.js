/**
 * Alert audio that tries NOT to steal focus from media / nav apps.
 * Uses Audio Session "transient"/"ambient" when available (Chrome),
 * short Web Audio chirps, and SpeechSynthesis for voice prompts.
 */

import { isNative, nativeSpeak, nativeBeep, nativeBoost, nativeBeepStop } from "./native.js";

let sharedCtx = null;
let chirpTimer = null;
let alertActive = false;
let voiceUntil = 0; // no beeps while the voice prompt is talking
let output = null;

function setAudioSessionTransient() {
  try {
    if (navigator.audioSession) {
      // Prefer transient (brief) or ambient (mixes with other audio)
      navigator.audioSession.type = "transient";
    }
  } catch {
    /* ignore */
  }
}

function setAudioSessionAmbient() {
  try {
    if (navigator.audioSession) {
      navigator.audioSession.type = "ambient";
    }
  } catch {
    /* ignore */
  }
}

function getCtx() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedCtx || sharedCtx.state === "closed") {
    // Avoid long-lived exclusive media session where possible
    try {
      sharedCtx = new Ctx({ latencyHint: "interactive" });
    } catch {
      sharedCtx = new Ctx();
    }
  }
  if (sharedCtx.state === "suspended") {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

/** Loud three-pulse beep — ducks, but doesn't stop, other players. */
export function playAlertChirp(volume01 = 1) {
  if (volume01 <= 0) return;
  // Android app: native sound that turns music down and works in the background
  if (isNative && nativeBeep(volume01)) return;
  setAudioSessionTransient();
  try {
    const ctx = getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (!output || output.context !== ctx) {
      output = ctx.createDynamicsCompressor(); // keeps full volume from crackling
      output.connect(ctx.destination);
    }
    const peak = Math.max(0.001, Math.min(1, volume01));
    // Square waves around 2 kHz cut through road noise and music
    [1800, 2400, 1800].forEach((freq, i) => {
      const t = now + i * 0.3;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(peak, t + 0.01);
      gain.gain.setValueAtTime(peak, t + 0.2);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.23);
      osc.connect(gain);
      gain.connect(output);
      osc.start(t);
      osc.stop(t + 0.25);
    });
  } catch (err) {
    console.warn("Chirp failed", err);
  }
}

/**
 * Start repeating beeps. The gap lets music come back between them.
 */
export function startAlertLoop(volume01 = 1) {
  if (alertActive) return;
  if (volume01 <= 0) return;
  alertActive = true;
  playAlertChirp(volume01);
  // 2.2s — less focus thrashing than sub-second loops
  chirpTimer = setInterval(() => {
    if (Date.now() >= voiceUntil) playAlertChirp(volume01);
  }, 2200);
}

export function stopAlertLoop() {
  if (alertActive && isNative) nativeBeepStop();
  if (chirpTimer) {
    clearInterval(chirpTimer);
    chirpTimer = null;
  }
  alertActive = false;
  setAudioSessionAmbient();
}

export function isAlertLoopActive() {
  return alertActive;
}

/** Spoken prompt via system TTS — usually mixes better than Web Audio on cars. */
export function speak(text, volume01 = 1) {
  if (!text) return;
  voiceUntil = Date.now() + 2500;
  if (isNative) nativeBoost(volume01, 2500);
  // Android app: native TTS (the WebView has no speech, and it must work in the background)
  if (isNative && nativeSpeak(text, volume01)) return;
  if (!window.speechSynthesis) return;
  setAudioSessionTransient();
  try {
    // Don't cancel mid-utterance from other apps aggressively if possible;
    // only clear our own queue.
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.0;
    u.pitch = 1.0;
    u.volume = Math.max(0, Math.min(1, volume01));
    u.lang = "en-US";
    // Prefer a clear English voice when available
    const voices = speechSynthesis.getVoices();
    const en = voices.find((v) => /en(-|_|$)/i.test(v.lang) && /google|microsoft|samsung|android/i.test(v.name))
      || voices.find((v) => /en(-|_|$)/i.test(v.lang));
    if (en) u.voice = en;
    speechSynthesis.speak(u);
  } catch (err) {
    console.warn("TTS failed", err);
  }
}

/** Warm up voices list (async on some Android WebViews). */
export function warmUpSpeech() {
  if (!window.speechSynthesis) return;
  speechSynthesis.getVoices();
  speechSynthesis.addEventListener("voiceschanged", () => {
    speechSynthesis.getVoices();
  });
}
