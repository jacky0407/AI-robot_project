"use client";

// 介面風格預覽：登入頁右上角切換「溫暖專業（方案 A）／糖果色立體按鈕／斜切流體漸層」，選了之後全站（學生端、教師端）都套用
// 參考 alchaincyf/huashu-design 的網頁風格庫 04 Friendly Geometric Candy、14 Angled Fluid Gradient（MIT），
// 色碼依我們的對比要求（文字 ≥ 4.5:1）調過，不是照抄。
// 做法：<html data-style="candy|fluid">（layout 開頭的小程式在畫面出來前就設好，不會閃），
// globals.css 依 data-style 覆寫 --a-* 變數（頁面本來就用 A.xxx 取色），再補上各風格的形狀（立體按鈕、漸層頁首等）。
// 選擇存在 localStorage（edubloom:style）。

import { useSyncExternalStore } from "react";
import { A } from "./theme";
import { STYLE_STORAGE_KEY } from "./themeMode";

export type LoginStyle = "a" | "candy" | "fluid";
export const LOGIN_STYLES: { value: LoginStyle; label: string }[] = [
  { value: "a", label: "溫暖專業" },
  { value: "candy", label: "糖果色立體按鈕" },
  { value: "fluid", label: "斜切流體漸層" },
];

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const getSnapshot = (): LoginStyle => {
  const v = document.documentElement.dataset.style;
  return v === "candy" || v === "fluid" ? v : "a";
};
const getServerSnapshot = (): LoginStyle => "a";

export function useLoginStyle(): [LoginStyle, (v: LoginStyle) => void] {
  const style = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const set = (v: LoginStyle) => {
    if (v === "a") delete document.documentElement.dataset.style;
    else document.documentElement.dataset.style = v;
    try {
      localStorage.setItem(STYLE_STORAGE_KEY, v);
    } catch {}
    listeners.forEach((l) => l());
  };
  return [style, set];
}

export function LoginStylePicker({ value, onChange }: { value: LoginStyle; onChange: (v: LoginStyle) => void }) {
  return (
    <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "13px", color: A.ink2 }}>
      <span className="login-style-label" style={{ color: "inherit" }}>風格</span>
      <select
        aria-label="介面風格"
        value={value}
        onChange={(e) => onChange(e.target.value as LoginStyle)}
        className="login-style-select"
        style={{ height: "34px", padding: "0 8px", borderRadius: "8px", border: `1px solid ${A.line}`, backgroundColor: A.card, color: A.ink, fontSize: "13px", cursor: "pointer" }}
      >
        {LOGIN_STYLES.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
    </label>
  );
}
