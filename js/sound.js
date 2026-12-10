/* Sound: BGM, creamate voices, and duel SFX (shuffle etc.), each with its own volume in localStorage. */

import { loadJson, mediaUrl } from "./local-assets.js";

const VOLUME_STORE = {
  bgm: "kirafan.volume.bgm",
  voice: "kirafan.volume.voice",
  sfx: "kirafan.volume.sfx",
};
const VOLUME_START = { bgm: 0.5, voice: 0.8, sfx: 0.8 };

let manifest = null;
let music = null;          // the background music playing: { audio, situation }
let waiting = null;        // music the browser would not start before a click

export async function loadSounds() {
  if (!manifest) {
    try {
      manifest = await loadJson("data/sounds.json");
    } catch {
      manifest = { bgm: {}, voice: {}, effects: [] };
    }
  }
  return manifest;
}

/** 0..1 — kind: bgm | voice | sfx */
export function volume(kind) {
  const v = localStorage.getItem(VOLUME_STORE[kind]);
  return v === null ? VOLUME_START[kind] : Math.min(1, Math.max(0, Number(v)));
}

export function setVolume(kind, v) {
  if (!VOLUME_STORE[kind]) return;
  localStorage.setItem(VOLUME_STORE[kind], String(v));
  if (kind === "bgm" && music) music.audio.volume = v;
}

function start(audio) {
  audio.play().catch(() => {
    // (autoplay refused until the page is clicked: start then)
    if (waiting) return;
    waiting = () => {
      document.removeEventListener("pointerdown", waiting);
      waiting = null;
      if (music && music.audio === audio) audio.play().catch(() => {});
    };
    document.addEventListener("pointerdown", waiting);
  });
}

/** a random piece of the situation's music
 *  (duel, advantage, disadvantage, win, lose, menu/deck, arena), looping
 *  but for a win or a loss; the same situation again keeps the piece that plays.
 *  deck ≡ menu (shared lobby pool under sound/BGM/menu/). */
export function playBgm(situation) {
  const key = situation === "deck" ? "menu" : situation;
  if (music && music.situation === key) return;
  stopBgm();
  const files = manifest?.bgm[key] || (key === "menu" ? manifest?.bgm?.deck : null);
  if (!files || !files.length) return;
  const name = files[Math.floor(Math.random() * files.length)];
  const rel = `sound/BGM/${key}/${name}`;
  const audio = new Audio();
  audio.loop = key !== "win" && key !== "lose";
  audio.volume = volume("bgm");
  music = { audio, situation: key };
  mediaUrl(rel).then((url) => {
    if (music?.audio !== audio) return;
    audio.src = url;
    start(audio);
  }).catch(() => {
    audio.src = rel;
    start(audio);
  });
}

export function stopBgm() {
  if (!music) return;
  music.audio.pause();
  music = null;
}

/** Current looping/situation key, or null when nothing is playing. */
export function bgmSituation() {
  return music?.situation || null;
}

/** Play a file under sound/. volKind: voice (creamate lines) or sfx (shuffle etc.).
 *  opts.start: seconds to seek before play (e.g. open.wav skips the first 0.1s). */
function playFile(rel, volKind = "voice", opts = {}) {
  const v = volume(volKind);
  if (v <= 0) return Promise.resolve(false);
  const start = Math.max(0, Number(opts.start) || 0);
  return mediaUrl(rel).then((url) => new Promise((resolve) => {
    const audio = new Audio(url);
    audio.volume = v;
    audio.addEventListener("ended", () => resolve(true));
    audio.addEventListener("error", () => resolve(false));
    const kick = () => {
      if (start > 0) {
        try { audio.currentTime = start; } catch { /* ignore */ }
      }
      audio.play().catch(() => resolve(false));
    };
    if (start > 0) {
      audio.addEventListener("loadedmetadata", kick, { once: true });
      audio.load();
    } else {
      kick();
    }
  })).catch(() => Promise.resolve(false));
}

/** Folder on disk for a voice kind (defeat→destroy/, alchemist→Alchemist/). */
function voiceDir(kind) {
  if (kind === "defeat") return "destroy";
  if (kind === "alchemist") return "Alchemist";
  return kind;
}

/** a creamate's line when it is summoned / activates / totteoki / attacks / falls (silent if missing);
 *  resolves once it has been said (at once when there is none or it cannot play) */
export function voice(kind, code) {
  if (!manifest?.voice[kind]?.includes(code)) return Promise.resolve(false);
  return playFile(`sound/${voiceDir(kind)}/${code}.mp3`, "voice");
}

/** Duel SFX (EDOPro-style names in sounds.json effects, or a direct file under sound/). */
export function sfx(name, opts = {}) {
  const want = String(name || "").trim();
  if (!want) return Promise.resolve(false);
  const lower = want.toLowerCase();
  const files = manifest?.effects || [];
  const file = files.find((f) => {
    const n = f.toLowerCase();
    return n === lower || n.startsWith(`${lower}.`) || n.replace(/\.[^.]+$/, "") === lower.replace(/\.[^.]+$/, "");
  });
  if (file) return playFile(`sound/${file}`, "sfx", opts);
  if (/\.(wav|mp3|ogg)$/i.test(want)) return playFile(`sound/${want}`, "sfx", opts);
  return playFile(`sound/${want}.wav`, "sfx", opts);
}

/** Deck shuffle / refresh SFX. */
export function playShuffle() {
  return sfx("shuffle.wav");
}

export function playTurnStart() {
  return sfx("turnstart.wav");
}

/** Phase advance SFX (not end phase). */
export function playPhase() {
  return sfx("phase.wav");
}

export function playDraw() {
  return sfx("draw.wav");
}

/** Village / totteoki / sanctuary pile inspect open (skip first 0.1s of the file). */
export function playOpen() {
  return sfx("open.wav", { start: 0.1 });
}

/** Closing that inspect panel. */
export function playClose() {
  return sfx("close.wav");
}

/** creamate / summoner chant only — no EDOPro default wav fallback when a line is missing */
export function playCue(kind, code) {
  return voice(kind, code);
}
