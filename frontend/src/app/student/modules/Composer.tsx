"use client";

// 對話底部的輸入框（像 ChatGPT）：固定在視窗正中間下方，不跟著對話內容移動；會隨內容長高
// - 聊天室：Enter 送出、Shift+Enter 換行
// - 一般作答：作答通常很長，Enter 換行、Ctrl／⌘+Enter 送出
// 上方工具列放 @ 機器人、我需要提示等按鈕；右下是送出按鈕

import { useEffect, useRef } from "react";
import { A } from "../../theme";

export default function Composer({
  value,
  onChange,
  onSend,
  sendLabel,
  sendDisabled,
  enterToSend,
  placeholder,
  maxLength,
  minHeight = 56,
  tools,
  extraActions,
  footnote,
  warning,
  attachment,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  sendLabel: string;
  sendDisabled: boolean;
  enterToSend: boolean;
  placeholder: string;
  maxLength: number;
  minHeight?: number;
  tools?: React.ReactNode;
  extraActions?: React.ReactNode;
  footnote?: React.ReactNode;
  warning?: string;
  // 選好、還沒送出的附檔（#137），顯示在輸入框上方
  attachment?: React.ReactNode;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  // 把輸入框的實際高度記在 --composer-h，對話捲到底時用來留空間（輸入框會隨內容長高）
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty("--composer-h", `${el.offsetHeight + 16}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 隨內容長高，最多到畫面的 40%
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, minHeight), Math.round(window.innerHeight * 0.4))}px`;
  }, [value, minHeight]);

  return (
    <>
    {/* 佔位：和輸入框一樣高，對話最後一則才不會被固定的輸入框蓋住 */}
    <div aria-hidden="true" style={{ height: "var(--composer-h, 200px)", flexShrink: 0 }} />
    <div ref={boxRef} style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 20, display: "flex", justifyContent: "center", padding: "10px 16px 16px", backgroundColor: A.page, borderTop: `1px solid ${A.line}` }}>
     <div style={{ width: "100%", maxWidth: "820px" }}>
      {warning && (
        <div role="alert" style={{ marginBottom: "8px", padding: "8px 12px", borderRadius: "6px", fontSize: "13px", color: A.ink, backgroundColor: A.badSoft, borderLeft: `3px solid ${A.bad}` }}>
          {warning}
        </div>
      )}
      <div style={{ borderRadius: "8px", border: `1px solid ${A.faint}`, backgroundColor: A.input, padding: "10px 12px 10px 16px" }}>
        {tools && <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "6px" }}>{tools}</div>}
        {attachment}
        <textarea
          ref={ref}
          value={value}
          maxLength={maxLength}
          rows={1}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            const send = enterToSend ? !e.shiftKey : e.ctrlKey || e.metaKey;
            if (send) {
              e.preventDefault();
              if (!sendDisabled) onSend();
            }
          }}
          placeholder={placeholder}
          style={{
            display: "block",
            width: "100%",
            boxSizing: "border-box",
            minHeight: `${minHeight}px`,
            padding: "4px 0",
            border: "none",
            outline: "none",
            resize: "none",
            backgroundColor: "transparent",
            color: A.ink,
            fontSize: "15px",
            lineHeight: 1.7,
            fontFamily: "inherit",
          }}
        />
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", marginTop: "6px", flexWrap: "wrap" }}>
          <span style={{ fontSize: "12px", color: A.muted, minWidth: 0 }}>{footnote}</span>
          <span style={{ display: "flex", gap: "8px", marginLeft: "auto" }}>
            {extraActions}
            <button
              type="button"
              onClick={onSend}
              disabled={sendDisabled}
              style={{
                minHeight: "40px",
                padding: "0 18px",
                borderRadius: "8px",
                border: "none",
                backgroundColor: sendDisabled ? A.line : A.primary,
                color: sendDisabled ? A.muted : A.onPrimary,
                fontSize: "13px",
                fontWeight: 700,
                cursor: sendDisabled ? "not-allowed" : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {sendLabel}
            </button>
          </span>
        </div>
      </div>
     </div>
    </div>
    </>
  );
}

// 輸入框上方的小按鈕（@機器人、我需要提示）
export function ToolChip({
  children,
  onClick,
  title,
  tone = "link",
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  title?: string;
  tone?: "link" | "warning" | "indigo";
  disabled?: boolean;
}) {
  // 評分機器人用注意色，其他用主色
  const color = tone === "warning" ? A.warn : A.primary;
  const border = tone === "warning" ? A.warnLine : A.goodLine;
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      disabled={disabled}
      style={{
        padding: "3px 10px",
        fontSize: "12px",
        borderRadius: "9999px",
        border: `1px solid ${border}`,
        backgroundColor: "transparent",
        color,
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {children}
    </button>
  );
}
