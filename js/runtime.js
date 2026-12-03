/** Where the app is running. Browsers cannot write real AppData — only origin storage. */

export function isTauri() {
  return typeof window !== "undefined"
    && !!(window.__TAURI__ || window.__TAURI_INTERNALS__);
}

export function invoke(cmd, args = {}) {
  const fn = window.__TAURI__?.core?.invoke;
  if (!fn) throw new Error("데스크톱 전용 기능입니다");
  return fn(cmd, args);
}

/** Alt+Enter / F11 → 전체화면 토글 (exe only). */
export function installFullscreenHotkeys() {
  if (!isTauri() || typeof document === "undefined") return;
  if (window.__kirafanFsHotkeys) return;
  window.__kirafanFsHotkeys = true;
  document.addEventListener("keydown", (e) => {
    const enter = e.key === "Enter" || e.code === "Enter" || e.code === "NumpadEnter";
    if (e.key !== "F11" && !(e.altKey && enter)) return;
    e.preventDefault();
    e.stopPropagation();
    invoke("toggle_fullscreen").catch(() => {});
  }, true);
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", installFullscreenHotkeys, { once: true });
  } else {
    installFullscreenHotkeys();
  }
}
