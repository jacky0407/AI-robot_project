"use client";

// 頁首右上角的深淺色切換（#64）
// 目前模式以 <html data-theme> 為準（layout 的開頭小程式已設好），用 useSyncExternalStore 讀，
// 伺服器端先當淺色，hydration 後自動對上，不會在 effect 裡 setState。

import { useSyncExternalStore } from "react";
import { A } from "./theme";
import { THEME_STORAGE_KEY, type ThemeMode } from "./themeMode";

const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  // 沒手動選過的人，系統切換深淺色時跟著變
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onSystem = () => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(THEME_STORAGE_KEY);
    } catch {}
    if (saved !== "light" && saved !== "dark") apply(mq.matches ? "dark" : "light", false);
  };
  mq.addEventListener("change", onSystem);
  return () => {
    listeners.delete(cb);
    mq.removeEventListener("change", onSystem);
  };
}

const getSnapshot = (): ThemeMode => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
const getServerSnapshot = (): ThemeMode => "light";

function apply(mode: ThemeMode, save: boolean) {
  document.documentElement.dataset.theme = mode;
  if (save) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {}
  }
  listeners.forEach((l) => l());
}

export function useThemeMode() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export default function ThemeToggle() {
  const mode = useThemeMode();
  const next: ThemeMode = mode === "dark" ? "light" : "dark";
  const label = mode === "dark" ? "切換成淺色" : "切換成深色";
  return (
    <button
      type="button"
      onClick={() => apply(next, true)}
      title={label}
      aria-label={label}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: "34px",
        height: "34px",
        flexShrink: 0,
        borderRadius: "8px",
        border: `1px solid ${A.line}`,
        backgroundColor: A.card,
        color: A.ink,
        cursor: "pointer",
      }}
    >
      {mode === "dark" ? (
        // 太陽：按了變淺色
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        // 月亮：按了變深色
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      )}
    </button>
  );
}
