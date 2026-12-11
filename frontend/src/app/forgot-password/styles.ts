// 忘記密碼／重設密碼兩頁共用的樣式（方案 A，與登入頁一致；#64）
import type { CSSProperties } from "react";
import { A, BODY_FONT, BTN_PRIMARY, CARD, TITLE_FONT } from "../theme";

export const authStyles: Record<string, CSSProperties> = {
  page: {
    minHeight: "100vh",
    backgroundColor: A.page,
    color: A.ink,
    fontFamily: BODY_FONT,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "24px",
  },
  card: {
    ...CARD,
    width: "100%",
    maxWidth: "380px",
    boxSizing: "border-box",
    padding: "28px",
    display: "flex",
    flexDirection: "column",
    gap: "16px",
  },
  title: { fontFamily: TITLE_FONT, fontSize: "26px", fontWeight: 700, margin: 0 },
  form: { display: "flex", flexDirection: "column", gap: "12px" },
  input: {
    width: "100%",
    boxSizing: "border-box",
    minHeight: "44px",
    padding: "10px 12px",
    borderRadius: "8px",
    border: `1px solid ${A.line}`,
    backgroundColor: A.input,
    color: A.ink,
    fontSize: "14px",
  },
  button: { ...BTN_PRIMARY, minHeight: "44px" },
  hint: { fontSize: "14px", color: A.muted, margin: 0, lineHeight: 1.7 },
  error: { fontSize: "14px", color: A.ink, margin: 0, padding: "10px 14px", borderRadius: "6px", backgroundColor: A.badSoft, borderLeft: `3px solid ${A.bad}` },
  success: { fontSize: "14px", color: A.ink, margin: 0, lineHeight: 1.7, padding: "10px 14px", borderRadius: "6px", backgroundColor: A.primarySoft, borderLeft: `3px solid ${A.primary}` },
  link: { fontSize: "13px", color: A.primary, textDecoration: "none", textAlign: "center" },
};
