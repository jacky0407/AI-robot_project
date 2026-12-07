// 深淺色模式：存在 localStorage；沒選過就跟著系統設定（#64）
// 這個檔沒有 "use client"，layout.tsx（伺服器元件）才能直接拿到字串。

export type ThemeMode = "light" | "dark";
export const THEME_STORAGE_KEY = "edubloom:theme";

// 放在 <head> 最前面，在畫面畫出來前就把 data-theme 設好，避免先閃一下淺色
export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme="light"}})();`;
