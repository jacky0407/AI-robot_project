// 深淺色模式：存在 localStorage；沒選過就跟著系統設定（#64）
// 這個檔沒有 "use client"，layout.tsx（伺服器元件）才能直接拿到字串。

export type ThemeMode = "light" | "dark";
export const THEME_STORAGE_KEY = "edubloom:theme";
// 介面風格預覽（登入頁右上角切換，全站套用）：a＝方案 A（預設）、candy＝糖果色立體按鈕、fluid＝斜切流體漸層
export const STYLE_STORAGE_KEY = "edubloom:style";

// 放在 <head> 最前面，在畫面畫出來前就把 data-theme 設好，避免先閃一下淺色
export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}document.documentElement.dataset.theme=t;var s=localStorage.getItem("${STYLE_STORAGE_KEY}");if(s==="candy"||s==="fluid")document.documentElement.dataset.style=s}catch(e){document.documentElement.dataset.theme="light"}})();`;
