// 介面風格方案 A「溫暖專業」（docs/UI_STYLE.md，2026-11-26 定案）
// 各頁改版時從這裡取色，不要再寫死色碼（#64）
// 色碼本身定義在 globals.css 的 --a-*：淺色、深色各一組，這裡只放變數名稱，
// 切換深淺色時整站跟著變，不用重新渲染。

export const A = {
  page: "var(--a-page)", // 頁面背景（米色紙張）
  card: "var(--a-card)", // 卡片、區塊
  input: "var(--a-input)", // 輸入框
  line: "var(--a-line)", // 邊框、分隔線
  ink: "var(--a-ink)", // 主要文字（墨色）
  ink2: "var(--a-ink2)", // 稍淡的內文
  muted: "var(--a-muted)", // 次要文字
  faint: "var(--a-faint)", // 線條與停用
  primary: "var(--a-primary)", // 主色：按鈕、目前頁籤、連結
  primaryHover: "var(--a-primary-hover)",
  onPrimary: "var(--a-on-primary)", // 主色、錯誤色底上的字
  brand: "var(--a-brand)", // 品牌綠：圖示、進度條；不放小字
  primarySoft: "var(--a-primary-soft)",
  highlight: "var(--a-highlight)", // 螢光筆：AI 引用的原文
  warn: "var(--a-warn)",
  warnSoft: "var(--a-warn-soft)",
  bad: "var(--a-bad)",
  badSoft: "var(--a-bad-soft)",
  goodLine: "var(--a-good-line)", // 提示框邊線
  warnLine: "var(--a-warn-line)",
  badLine: "var(--a-bad-line)",
  overlay: "var(--a-overlay)", // 對話框後面的遮罩
  hover: "var(--a-hover)", // 滑過時的底色：淺色變暗、深色變亮
} as const;

// 標題用明體、內文用黑體；網路字型載入前或失敗時退回系統的明體／黑體
export const TITLE_FONT = 'var(--font-serif-tc), "Noto Serif TC", "Songti TC", "PMingLiU", serif';
export const BODY_FONT = 'var(--font-sans-tc), "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif';

// AI 引用學生原文：下半截劃螢光筆（app-12）
export const MARK_STYLE = {
  background: `linear-gradient(transparent 55%, ${A.highlight} 55%, ${A.highlight} 92%, transparent 92%)`,
  color: "inherit",
} as const;

// 常用元件樣式（UI_STYLE §4）
export const BTN_PRIMARY = {
  padding: "9px 18px",
  borderRadius: "8px",
  border: "none",
  backgroundColor: A.primary,
  color: A.onPrimary,
  fontSize: "14px",
  fontWeight: 700,
  cursor: "pointer",
  textDecoration: "none",
} as const;

export const BTN_SECONDARY = {
  ...BTN_PRIMARY,
  border: `1px solid ${A.line}`,
  backgroundColor: A.card,
  color: A.ink,
} as const;

export const CARD = {
  backgroundColor: A.card,
  border: `1px solid ${A.line}`,
  borderRadius: "6px",
} as const;
