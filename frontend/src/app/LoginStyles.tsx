"use client";

// 登入頁的風格預覽（只在登入頁）：右上角切換「溫暖專業（方案 A）／糖果色立體按鈕／斜切流體漸層」
// 參考 alchaincyf/huashu-design 的網頁風格庫 04 Friendly Geometric Candy、14 Angled Fluid Gradient（MIT），
// 色碼依我們的對比要求（文字 ≥ 4.5:1）調過，不是照抄。
// 做法：登入頁最外層掛 data-login-style，在那一層覆寫 --a-* 變數（頁面本來就用 A.xxx 取色），
// 再用 class 補上各風格的形狀（立體按鈕、斜切漸層帶等）。選擇存在 localStorage，只影響登入頁。

import { useSyncExternalStore } from "react";
import { A } from "./theme";

export type LoginStyle = "a" | "candy" | "fluid";
export const LOGIN_STYLES: { value: LoginStyle; label: string }[] = [
  { value: "a", label: "溫暖專業" },
  { value: "candy", label: "糖果色立體按鈕" },
  { value: "fluid", label: "斜切流體漸層" },
];

const KEY = "edubloom:login-style";
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const getSnapshot = (): LoginStyle => {
  try {
    const v = localStorage.getItem(KEY);
    return v === "candy" || v === "fluid" ? v : "a";
  } catch {
    return "a";
  }
};
const getServerSnapshot = (): LoginStyle => "a";

export function useLoginStyle(): [LoginStyle, (v: LoginStyle) => void] {
  const style = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const set = (v: LoginStyle) => {
    try {
      localStorage.setItem(KEY, v);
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
        aria-label="登入頁風格"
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

// 各風格的變數與形狀；用字串插入 <style>（只在登入頁掛上）
export const LOGIN_STYLE_CSS = `
/* ───── 糖果色立體按鈕（Duolingo 式）：白底、高飽和綠、大圓角、底部硬陰影＝可以按下去 ───── */
.login-root[data-login-style="candy"] {
  --a-page: #ffffff; --a-card: #ffffff; --a-input: #f7f7f7; --a-line: #e5e5e5;
  --a-ink: #3c3c3c; --a-ink2: #4b4b4b; --a-muted: #6b7280; --a-faint: #afafaf;
  --a-primary: #2f7a00; --a-primary-hover: #276600; --a-on-primary: #1d3b00; --a-brand: #58cc02;
  --a-primary-soft: #e9f9db; --a-highlight: #ffc800; --a-warn: #b35c00; --a-warn-soft: #fff4d6;
  --a-bad: #d1302f; --a-bad-soft: #ffe7e7; --a-hover: rgba(0, 0, 0, 0.05);
  --candy-btn: #58cc02; --candy-btn-edge: #46a302; --candy-blue: #0f6fa0;
}
:root[data-theme="dark"] .login-root[data-login-style="candy"] {
  --a-page: #131f24; --a-card: #1a2b32; --a-input: #202f36; --a-line: #37464f;
  --a-ink: #f1f7fb; --a-ink2: #dce6ec; --a-muted: #a3b1ba; --a-faint: #52656d;
  --a-primary: #7ddc3a; --a-primary-hover: #93e65a; --a-on-primary: #102000; --a-brand: #58cc02;
  --a-primary-soft: #1f3a1a; --a-warn: #ffc94d; --a-warn-soft: #3a2f12; --a-bad: #ff8a80; --a-bad-soft: #3d2020;
  --a-hover: rgba(255, 255, 255, 0.06); --candy-blue: #5cc8ff;
}
.login-root[data-login-style="candy"] h1,
.login-root[data-login-style="candy"] h2 { font-family: var(--font-sans-tc), "Nunito", sans-serif !important; font-weight: 900 !important; letter-spacing: 0.02em; }
.login-root[data-login-style="candy"] .login-brand { background: var(--a-highlight) !important; border: none !important; color: #3c3c3c !important; font-weight: 800; }
.login-root[data-login-style="candy"] .login-card { border-radius: 18px !important; border: 2px solid var(--a-line) !important; box-shadow: 0 4px 0 var(--a-line); }
.login-root[data-login-style="candy"] .login-input { border-radius: 14px !important; border: 2px solid var(--a-line) !important; font-weight: 600; }
.login-root[data-login-style="candy"] .login-input:focus { border-color: var(--candy-blue) !important; outline: none; }
.login-root[data-login-style="candy"] .login-btn-primary,
.login-root[data-login-style="candy"] .login-btn-secondary,
.login-root[data-login-style="candy"] .login-google {
  border-radius: 14px !important; font-weight: 800 !important; letter-spacing: 0.04em;
  transition: transform 0.08s, box-shadow 0.08s;
}
.login-root[data-login-style="candy"] .login-btn-primary { background: var(--candy-btn) !important; color: var(--a-on-primary) !important; box-shadow: 0 4px 0 var(--candy-btn-edge); }
.login-root[data-login-style="candy"] .login-btn-secondary,
.login-root[data-login-style="candy"] .login-google { border: 2px solid var(--a-line) !important; box-shadow: 0 4px 0 var(--a-line); color: var(--candy-blue) !important; background: var(--a-card) !important; }
.login-root[data-login-style="candy"] .login-btn-primary:active:not(:disabled),
.login-root[data-login-style="candy"] .login-btn-secondary:active:not(:disabled),
.login-root[data-login-style="candy"] .login-google:active:not(:disabled) { transform: translateY(4px); box-shadow: none; }
.login-root[data-login-style="candy"] .auth-tab[aria-pressed="true"] { box-shadow: inset 0 -4px 0 var(--candy-btn) !important; }
.login-root[data-login-style="candy"] .login-note { border-radius: 14px !important; border-left: none !important; border: 2px solid var(--a-line); }

/* ───── 斜切流體漸層（Stripe 式）：上半部斜切的多色漸層帶，白卡片浮在上面 ───── */
.login-root[data-login-style="fluid"] {
  --a-page: #ffffff; --a-card: #ffffff; --a-input: #f6f9fc; --a-line: #e3e8ee;
  --a-ink: #0a2540; --a-ink2: #1f3b5a; --a-muted: #425466; --a-faint: #adbdcc;
  --a-primary: #635bff; --a-primary-hover: #5147e8; --a-on-primary: #ffffff; --a-brand: #635bff;
  --a-primary-soft: #eeedff; --a-hover: rgba(10, 37, 64, 0.05);
  --fluid-btn: #0a2540; --fluid-btn-text: #ffffff;
  --fluid-gradient: linear-gradient(160deg, #4338ca 0%, #635bff 32%, #2563eb 58%, #06b6d4 82%, #f9a8d4 100%);
  position: relative; overflow: hidden; isolation: isolate;
}
:root[data-theme="dark"] .login-root[data-login-style="fluid"] {
  --a-page: #0a0f1f; --a-card: #121a2f; --a-input: #182241; --a-line: #26314f;
  --a-ink: #e6e9f2; --a-ink2: #cfd5e6; --a-muted: #9aa4bf; --a-faint: #4a5677;
  --a-primary: #a5a0ff; --a-primary-hover: #bdb9ff; --a-on-primary: #0a0f1f; --a-primary-soft: #1f2350;
  --a-hover: rgba(255, 255, 255, 0.06);
  --fluid-btn: #635bff; --fluid-btn-text: #ffffff;
  --fluid-gradient: linear-gradient(160deg, #1e1b4b 0%, #3730a3 32%, #1e40af 58%, #0e7490 82%, #831843 100%);
}
.login-root[data-login-style="fluid"]::before {
  content: ""; position: absolute; z-index: -1; left: 0; right: 0; top: 0; height: min(62vh, 560px);
  background: var(--fluid-gradient); background-size: 160% 160%;
  clip-path: polygon(0 0, 100% 0, 100% 62%, 0 100%);
  animation: fluid-flow 16s ease-in-out infinite alternate;
}
@keyframes fluid-flow { from { background-position: 0% 30%; } to { background-position: 100% 70%; } }
@media (prefers-reduced-motion: reduce) { .login-root[data-login-style="fluid"]::before { animation: none; } }
.login-root[data-login-style="fluid"] h1,
.login-root[data-login-style="fluid"] h2 { font-family: var(--font-sans-tc), "Inter", sans-serif !important; font-weight: 800 !important; letter-spacing: -0.01em; }
/* 漸層帶上的標題與說明：白字（上半部是深靛藍到藍，白字對比 ≥ 4.7:1） */
.login-root[data-login-style="fluid"] .login-hero h1,
.login-root[data-login-style="fluid"] .login-hero p { color: #ffffff !important; }
.login-root[data-login-style="fluid"] .login-hero p { text-shadow: 0 1px 2px rgba(10, 37, 64, 0.35); }
.login-root[data-login-style="fluid"] .login-style-label { color: #ffffff !important; }
.login-root[data-login-style="fluid"] .login-brand { background: rgba(255, 255, 255, 0.18) !important; border-color: rgba(255, 255, 255, 0.45) !important; color: #ffffff !important; }
.login-root[data-login-style="fluid"] .login-card {
  border: none !important; border-radius: 12px !important;
  box-shadow: 0 30px 60px -12px rgba(50, 50, 93, 0.25), 0 18px 36px -18px rgba(0, 0, 0, 0.3);
}
.login-root[data-login-style="fluid"] .login-input { border-radius: 8px !important; }
.login-root[data-login-style="fluid"] .login-input:focus { border-color: var(--a-primary) !important; outline: none; box-shadow: 0 0 0 3px var(--a-primary-soft); }
.login-root[data-login-style="fluid"] .login-btn-primary { background: var(--fluid-btn) !important; color: var(--fluid-btn-text) !important; border-radius: 9999px !important; }
.login-root[data-login-style="fluid"] .login-btn-primary:hover:not(:disabled) { filter: brightness(1.15); }
.login-root[data-login-style="fluid"] .login-btn-secondary,
.login-root[data-login-style="fluid"] .login-google { border-radius: 9999px !important; }
.login-root[data-login-style="fluid"] .login-note { border-radius: 8px !important; box-shadow: 0 8px 20px -8px rgba(50, 50, 93, 0.25); }
@media (max-width: 480px) { .login-style-label { display: none; } }
`;
