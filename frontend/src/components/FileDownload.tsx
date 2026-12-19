"use client";

// 下載原始檔的按鈕（#137）：點了先問後端拿短時效連結再下載；失敗（沒權限、檔案已刪）把原因顯示在旁邊
// variant：button＝小按鈕（清單用）、link＝像連結的檔名（訊息裡的附檔用）

import { useState } from "react";
import { ApiError, downloadFile } from "@/utils/api";
import { A } from "@/app/theme";

export default function FileDownload({
  fileId,
  label = "下載",
  variant = "button",
  color,
}: {
  fileId: string;
  label?: React.ReactNode;
  variant?: "button" | "link";
  // link 樣式的文字顏色（放在主色氣泡裡時用白字）
  color?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      await downloadFile(fileId);
    } catch (err) {
      setError(err instanceof ApiError ? (err.code === "FILE_NOT_FOUND" ? "找不到檔案（可能已刪除）" : err.message) : "下載失敗，請稍後再試");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
      <button
        type="button"
        onClick={run}
        disabled={busy}
        title="下載原始檔"
        style={
          variant === "link"
            ? { padding: 0, border: "none", background: "none", color: color ?? A.primary, fontSize: "inherit", textDecoration: "underline", textUnderlineOffset: "2px", cursor: busy ? "default" : "pointer", fontFamily: "inherit", textAlign: "left" }
            : { padding: "4px 10px", fontSize: "12px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: "transparent", color: A.primary, fontWeight: 700, cursor: busy ? "default" : "pointer", whiteSpace: "nowrap", opacity: busy ? 0.6 : 1 }
        }
      >
        {busy ? "準備下載…" : label}
      </button>
      {error && (
        <span role="alert" style={{ fontSize: "12px", color: variant === "link" && color ? color : A.bad }}>
          {error}
        </span>
      )}
    </span>
  );
}
