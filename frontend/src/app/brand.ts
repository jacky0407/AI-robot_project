// 系統名稱與圖示（#62）：改名只改這裡
// 圖示檔：src/app/icon.png、favicon.ico、apple-icon.png（Next.js 自動帶進 <head>），頁面內用 /brand-icon.png
export const APP_NAME = "EduBloom_AI";
export const APP_NAME_ZH = "早療特教專業發展實驗室";
export const APP_TITLE = `${APP_NAME}｜${APP_NAME_ZH}`;
export const APP_ICON = "/brand-icon.png";

// 登入首頁的品牌區（2026-12-07 依團隊提供的圖）
export const HERO = {
  name: "EduBloom AI",
  title: "早療特教專業力實驗室",
  subtitle: "AI 互動模擬與專業實作學習平台",
  motto: "Learn. Practice. Reflect. Grow.",
  slogan: "從理解到實作，讓專業在每一次練習中成長。",
} as const;
