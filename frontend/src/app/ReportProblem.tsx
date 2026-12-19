"use client";

// 回報問題（#91，需求說明書 PRI-003、學生端「問題回報」）
// - 頁首右上角的「回報問題」：任何頁面都能回報（學生端與教師端共用頁首）
// - 聊天室每則訊息旁的「回報」：呼叫 openReport({ target_type: "chat_message", target_id, preview })，指出是哪一則
// - 視窗裡第二個分頁「我回報過的」：看處理進度與管理者寫的處理結果
// 後端：POST /api/problem-reports、GET /api/problem-reports/mine（backend/api/problem_reports.py）
//   說明欄有個資會被擋（PII_DETECTED）：請改用「回報這則訊息」，管理者看得到原文
//   course_id 從網址帶（?course= 或 /courses/:id），page 只送路徑

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { ApiError, apiFetch } from "@/utils/api";
import { A, BODY_FONT, TITLE_FONT } from "./theme";

export type ReportCategory = "technical" | "content" | "privacy" | "ai_response";
export type ReportTarget = { target_type: "chat_message" | "attempt" | "form_response"; target_id: string; preview?: string };

type OpenDetail = (ReportTarget & { category?: ReportCategory }) | null;
type MyReport = {
  id: string;
  category: ReportCategory;
  description: string;
  target_type: string | null;
  page: string | null;
  status: "open" | "in_progress" | "resolved" | "dismissed";
  resolution_note: string | null;
  handled_at: string | null;
  created_at: string;
};

const EVENT = "edubloom:report-problem";

// 從任何地方打開回報視窗（例如聊天室訊息旁的「回報」）
export function openReport(detail?: ReportTarget & { category?: ReportCategory }) {
  window.dispatchEvent(new CustomEvent<OpenDetail>(EVENT, { detail: detail ?? null }));
}

export const CATEGORIES: { value: ReportCategory; label: string; desc: string }[] = [
  { value: "technical", label: "技術問題", desc: "按了沒反應、畫面錯誤、上傳失敗" },
  { value: "content", label: "內容問題", desc: "題目、教材或評分規準有錯" },
  { value: "privacy", label: "個資", desc: "不小心寫了或看到可以認出人的資料" },
  { value: "ai_response", label: "AI 不當回覆", desc: "AI 的回覆或評分不恰當、有偏見" },
];
export const CATEGORY_LABEL: Record<ReportCategory, string> = { technical: "技術問題", content: "內容問題", privacy: "個資", ai_response: "AI 不當回覆" };
export const STATUS_LABEL: Record<MyReport["status"], string> = { open: "待處理", in_progress: "處理中", resolved: "已處理", dismissed: "不處理" };
const TARGET_LABEL: Record<string, string> = { chat_message: "聊天訊息", attempt: "作答", form_response: "表單填答" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function ReportProblem() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"new" | "mine">("new");
  const [category, setCategory] = useState<ReportCategory | null>(null);
  const [target, setTarget] = useState<ReportTarget | null>(null);
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [mine, setMine] = useState<MyReport[] | null>(null);
  const [mineError, setMineError] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);

  // 課程：?course= 或路徑裡的 /courses/:id
  const fromPath = pathname?.match(/\/courses\/([0-9a-f-]{36})/i)?.[1];
  const courseParam = searchParams.get("course");
  const courseId = [courseParam, fromPath].find((x) => x && UUID.test(x)) ?? null;

  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<OpenDetail>).detail;
      setOpen(true);
      setTab("new");
      setDone(false);
      setError("");
      setTarget(d ? { target_type: d.target_type, target_id: d.target_id, preview: d.preview } : null);
      if (d?.category) setCategory(d.category);
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    dialogRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const loadMine = () =>
    apiFetch<{ data: MyReport[] }>("/api/problem-reports/mine").then(
      (res) => {
        setMine(res.data);
        setMineError("");
      },
      (err) => {
        setMine([]);
        setMineError(err instanceof ApiError && err.status === 503 ? "問題回報功能還沒啟用（資料庫需要執行 migration 037）。" : err instanceof ApiError ? err.message : "讀不到回報紀錄");
      }
    );

  const showMine = () => {
    setTab("mine");
    setMine(null);
    loadMine();
  };

  const reset = () => {
    setCategory(null);
    setTarget(null);
    setDescription("");
    setDone(false);
    setError("");
  };

  const submit = async () => {
    if (!category) return setError("請先選問題類型");
    if (!description.trim()) return setError("請簡單說明發生了什麼事");
    setBusy(true);
    setError("");
    try {
      await apiFetch("/api/problem-reports", {
        method: "POST",
        body: JSON.stringify({
          category,
          description: description.trim(),
          ...(target ? { target_type: target.target_type, target_id: target.target_id } : {}),
          ...(courseId ? { course_id: courseId } : {}),
          page: pathname,
        }),
      });
      setDone(true);
      setDescription("");
      setTarget(null);
      setCategory(null);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "PII_DETECTED")
          setError(`說明裡疑似有個資，請拿掉後再送出。${target ? "" : "如果是某則訊息寫了個資，請到那則訊息按「回報」，管理者就看得到原文。"}`);
        else if (err.code === "TOO_MANY_REPORTS") setError("今天回報的次數太多了，請明天再試，或直接聯絡老師。");
        else if (err.code === "TARGET_NOT_FOUND") setError("找不到你要回報的那則內容，可能已經被刪除。");
        else if (err.code === "COURSE_NOT_FOUND") setError("你不在這門課裡，請回到課程頁再回報。");
        else if (err.status === 503) setError("問題回報功能還沒啟用，請直接聯絡老師。");
        else if (err.status === 401) setError("登入已過期，請重新登入後再回報。");
        else setError(err.message);
      } else setError("連不到後端，請稍後再試。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => openReport()} className="rp-open" title="回報問題（技術、內容、個資、AI 不當回覆）">
        <span className="rp-long">回報問題</span>
        <span className="rp-short">回報</span>
      </button>

      {open && (
        <div className="rp-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="rp-title" className="rp-dialog">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
              <h2 id="rp-title" style={{ fontFamily: TITLE_FONT, fontSize: "18px", fontWeight: 700, margin: 0 }}>
                回報問題
              </h2>
              <button type="button" onClick={() => setOpen(false)} aria-label="關閉" style={iconBtn}>
                ✕
              </button>
            </div>
            <div role="tablist" style={{ display: "flex", borderBottom: `1px solid ${A.line}`, margin: "10px 0 14px" }}>
              <button type="button" role="tab" aria-selected={tab === "new"} onClick={() => setTab("new")} style={tabBtn(tab === "new")}>
                回報
              </button>
              <button type="button" role="tab" aria-selected={tab === "mine"} onClick={showMine} style={tabBtn(tab === "mine")}>
                我回報過的
              </button>
            </div>

            {tab === "new" && done && (
              <div>
                <p style={{ margin: 0, padding: "12px 14px", borderRadius: "6px", fontSize: "14px", lineHeight: 1.7, backgroundColor: A.primarySoft, borderLeft: `3px solid ${A.primary}` }}>
                  已經送出，謝謝你。管理者處理後，結果會顯示在「我回報過的」。
                </p>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "14px" }}>
                  <button type="button" onClick={showMine} style={secondary}>
                    看我回報過的
                  </button>
                  <button type="button" onClick={reset} style={primary(false)}>
                    再回報一個
                  </button>
                </div>
              </div>
            )}

            {tab === "new" && !done && (
              <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                {target && (
                  <div style={{ padding: "10px 12px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: A.page }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", fontSize: "12px", color: A.muted }}>
                      <span>回報這則{TARGET_LABEL[target.target_type] ?? "內容"}</span>
                      <button type="button" onClick={() => setTarget(null)} style={{ border: "none", background: "none", padding: 0, fontSize: "12px", color: A.primary, cursor: "pointer" }}>
                        不指定
                      </button>
                    </div>
                    {target.preview && (
                      <p style={{ margin: "4px 0 0", fontSize: "13px", lineHeight: 1.6, color: A.ink2, whiteSpace: "pre-wrap", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                        {target.preview}
                      </p>
                    )}
                  </div>
                )}

                <fieldset style={{ border: "none", margin: 0, padding: 0 }}>
                  <legend style={label}>問題類型</legend>
                  <div className="rp-cats">
                    {CATEGORIES.map((c) => {
                      const on = category === c.value;
                      return (
                        <label
                          key={c.value}
                          style={{ display: "block", padding: "10px 12px", borderRadius: "6px", border: `1px solid ${on ? A.primary : A.line}`, backgroundColor: on ? A.primarySoft : A.card, cursor: "pointer" }}
                        >
                          <input type="radio" name="rp-category" value={c.value} checked={on} onChange={() => setCategory(c.value)} style={{ position: "absolute", opacity: 0, pointerEvents: "none" }} />
                          <span style={{ display: "block", fontSize: "14px", fontWeight: 700, color: on ? A.primary : A.ink }}>{c.label}</span>
                          <span style={{ display: "block", fontSize: "12px", color: A.muted, marginTop: "2px", lineHeight: 1.5 }}>{c.desc}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                <div>
                  <label htmlFor="rp-desc" style={label}>
                    發生了什麼事
                  </label>
                  <textarea
                    id="rp-desc"
                    rows={4}
                    maxLength={2000}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={category === "privacy" ? "例如：我在第 2 關的作答裡打了孩子的全名（不要在這裡再寫一次個資）" : "例如：按「送出評分」後一直轉圈，等了 3 分鐘都沒有結果"}
                    style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", borderRadius: "8px", border: `1px solid ${A.line}`, backgroundColor: A.input, color: A.ink, fontSize: "14px", lineHeight: 1.6, fontFamily: "inherit", resize: "vertical" }}
                  />
                  <p style={{ margin: "4px 0 0", fontSize: "12px", color: A.muted, lineHeight: 1.6 }}>
                    請不要在這裡寫姓名、電話等個資。{target ? "" : "如果是聊天室的某一則訊息，到那則訊息旁按「回報」，管理者就看得到原文。"}
                  </p>
                </div>

                {error && (
                  <p role="alert" style={{ margin: 0, padding: "8px 12px", borderRadius: "6px", fontSize: "13px", lineHeight: 1.6, color: A.ink, backgroundColor: A.warnSoft, borderLeft: `3px solid ${A.warn}` }}>
                    {error}
                  </p>
                )}

                <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                  <button type="button" onClick={() => setOpen(false)} style={secondary}>
                    取消
                  </button>
                  <button type="button" onClick={submit} disabled={busy} style={primary(busy)}>
                    {busy ? "送出中…" : "送出回報"}
                  </button>
                </div>
              </div>
            )}

            {tab === "mine" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {mine === null && <p style={muted}>讀取中…</p>}
                {mineError && <p style={{ ...muted, color: A.bad }}>{mineError}</p>}
                {mine && mine.length === 0 && !mineError && <p style={muted}>還沒有回報過問題。</p>}
                {mine?.map((r) => (
                  <div key={r.id} style={{ padding: "12px 14px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: A.card }}>
                    <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap", fontSize: "12px", color: A.muted }}>
                      <StatusTag status={r.status} />
                      <span style={{ fontWeight: 700, color: A.ink2 }}>{CATEGORY_LABEL[r.category] ?? r.category}</span>
                      {r.target_type && <span>・指出一則{TARGET_LABEL[r.target_type] ?? "內容"}</span>}
                      <span>・{new Date(r.created_at).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                    </div>
                    <p style={{ margin: "6px 0 0", fontSize: "14px", lineHeight: 1.6, whiteSpace: "pre-wrap", color: A.ink }}>{r.description}</p>
                    {r.resolution_note && (
                      <p style={{ margin: "8px 0 0", padding: "8px 10px", borderRadius: "6px", fontSize: "13px", lineHeight: 1.6, backgroundColor: A.page, color: A.ink2, whiteSpace: "pre-wrap" }}>
                        <b style={{ color: A.ink }}>處理結果：</b>
                        {r.resolution_note}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <style>{`
        .rp-open {
          display: inline-flex; align-items: center; height: 34px; box-sizing: border-box; padding: 0 12px;
          font-size: 13px; border-radius: 8px; border: 1px solid ${A.line}; background-color: ${A.card}; color: ${A.ink};
          cursor: pointer; white-space: nowrap; font-family: ${BODY_FONT};
        }
        .rp-open:hover { background-color: ${A.hover}; }
        .rp-short { display: none; }
        @media (max-width: 480px) { .rp-long { display: none; } .rp-short { display: inline; } .rp-open { padding: 0 10px; } }
        .rp-backdrop { position: fixed; inset: 0; z-index: 80; background-color: ${A.overlay}; display: flex; align-items: flex-start; justify-content: center; padding: 6vh 16px 16px; overflow-y: auto; }
        .rp-dialog { width: min(560px, 100%); box-sizing: border-box; padding: 20px 22px; border-radius: 10px; background-color: ${A.card}; color: ${A.ink}; border: 1px solid ${A.line}; box-shadow: 0 12px 40px rgba(0,0,0,0.18); font-family: ${BODY_FONT}; outline: none; }
        .rp-cats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
        .rp-cats label:has(input:focus-visible) { outline: 2px solid ${A.primary}; outline-offset: 2px; }
        @media (max-width: 420px) { .rp-dialog { padding: 16px; } }
      `}</style>
    </>
  );
}

export function StatusTag({ status }: { status: MyReport["status"] }) {
  const c =
    status === "open"
      ? { color: A.warn, bg: A.warnSoft }
      : status === "in_progress"
        ? { color: A.primary, bg: A.primarySoft }
        : { color: A.muted, bg: A.page };
  return <span style={{ fontSize: "12px", fontWeight: 700, padding: "1px 9px", borderRadius: "9999px", color: c.color, backgroundColor: c.bg }}>{STATUS_LABEL[status] ?? status}</span>;
}

const label: React.CSSProperties = { display: "block", padding: 0, fontSize: "13px", fontWeight: 700, color: A.ink2, marginBottom: "6px" };
const muted: React.CSSProperties = { margin: 0, fontSize: "14px", color: A.muted };
const iconBtn: React.CSSProperties = { width: "32px", height: "32px", borderRadius: "6px", border: "none", background: "none", color: A.muted, fontSize: "16px", cursor: "pointer" };
const tabBtn = (active: boolean): React.CSSProperties => ({
  padding: "8px 14px",
  border: "none",
  borderBottom: `2px solid ${active ? A.primary : "transparent"}`,
  marginBottom: "-1px",
  background: "none",
  color: active ? A.primary : A.ink2,
  fontSize: "14px",
  fontWeight: 700,
  cursor: "pointer",
});
const secondary: React.CSSProperties = { minHeight: "38px", padding: "0 16px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: A.card, color: A.ink, fontSize: "14px", cursor: "pointer" };
const primary = (busy: boolean): React.CSSProperties => ({
  minHeight: "38px",
  padding: "0 18px",
  borderRadius: "6px",
  border: "none",
  backgroundColor: A.primary,
  color: A.onPrimary,
  fontSize: "14px",
  fontWeight: 700,
  cursor: busy ? "default" : "pointer",
  opacity: busy ? 0.6 : 1,
});
