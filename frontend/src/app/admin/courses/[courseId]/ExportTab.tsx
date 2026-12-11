"use client";

// 課程詳細頁：資料匯出（DAT-001；原本在「機器人與複核」頁右側，改成匯出目前這門課）
// 研究用（去識別化、只含同意研究使用的學生）／教學用（含姓名）
// 後端：POST /api/export/research、POST /api/export/teaching（backend/api/export.py），只限教授

import { useState } from "react";
import { ApiError, apiDownload } from "@/utils/api";
import { A, TITLE_FONT } from "../../../theme";

type Kind = "research" | "teaching";
// 匯出什麼（#83）：作答或聊天訊息各一個 CSV，或兩個都放進同一個 Excel（兩個工作表）
type Output = "attempts_csv" | "chat_csv" | "xlsx";
const OUTPUTS: { value: Output; label: string; hint: string }[] = [
  { value: "attempts_csv", label: "作答（CSV）", hint: "一列一次作答：AI 評分、提示、教師判定" },
  { value: "chat_csv", label: "聊天訊息（CSV）", hint: "一列一則聊天室訊息：哪個機器人回答、怎麼選的、助教引用" },
  { value: "xlsx", label: "兩者（Excel）", hint: "一個 Excel 檔，「作答」「聊天訊息」兩個工作表" },
];

const field: React.CSSProperties = {
  boxSizing: "border-box",
  width: "100%",
  padding: "6px 8px",
  borderRadius: "6px",
  border: `1px solid ${A.line}`,
  backgroundColor: A.input,
  color: A.ink,
  fontSize: "13px",
};

export default function ExportTab({ courseId }: { courseId: string }) {
  const [kind, setKind] = useState<Kind>("research");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [includeContent, setIncludeContent] = useState(false);
  const [output, setOutput] = useState<Output>("attempts_csv");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const handleExport = async () => {
    if (!courseId) return;
    if (kind === "teaching" && !window.confirm("教學用資料含學生姓名與 Email，只能用於教學管理，不可用於研究發表。確定要匯出嗎？")) return;
    setBusy(true);
    setMsg(null);
    try {
      const body = {
        course_id: courseId,
        include_content: includeContent,
        dataset: output === "chat_csv" ? "chat_messages" : "attempts",
        format: output === "xlsx" ? "xlsx" : "csv",
        ...(dateFrom ? { date_from: dateFrom } : {}),
        ...(dateTo ? { date_to: dateTo } : {}),
      };
      const { blob, filename, headers } = await apiDownload(`/api/export/${kind}`, { method: "POST", body: JSON.stringify(body) });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename ?? `${kind}-export.${output === "xlsx" ? "xlsx" : "csv"}`;
      a.click();
      URL.revokeObjectURL(url);
      const count = headers.get("X-Export-Row-Count");
      const chatCount = headers.get("X-Export-Chat-Count");
      setMsg({
        ok: true,
        text:
          count === "0" && kind === "research"
            ? "已匯出，但沒有資料：目前沒有學生同意研究使用（研究同意書功能上線後才會有資料）。"
            : output === "chat_csv"
              ? `已匯出 ${count ?? ""} 則聊天訊息。`
              : output === "xlsx"
                ? `已匯出 ${count ?? ""} 筆作答、${chatCount ?? ""} 則聊天訊息。`
                : `已匯出 ${count ?? ""} 筆作答。`,
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? `匯出失敗：${err.message}` : "匯出失敗：連不到後端" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px", maxWidth: "520px", fontSize: "13px", color: A.ink2 }}>
      <div>
        <h2 style={{ fontFamily: TITLE_FONT, fontSize: "16px", fontWeight: 700, margin: "0 0 4px", color: A.ink }}>資料匯出</h2>
        <p style={{ fontSize: "12px", color: A.muted, margin: 0 }}>把這門課學生的作答、評分與聊天訊息匯出成 CSV 或 Excel。每個欄位的意思見資料字典（docs/DATA_DICTIONARY.md）。</p>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
        <label style={{ display: "flex", gap: "6px", alignItems: "flex-start" }}>
          <input type="radio" checked={kind === "research"} onChange={() => setKind("research")} />
          <span>
            研究用（去識別化）
            <br />
            <span style={{ color: A.muted }}>姓名、Email 換成匿名研究編號；只含同意研究使用的學生</span>
          </span>
        </label>
        <label style={{ display: "flex", gap: "6px", alignItems: "flex-start" }}>
          <input type="radio" checked={kind === "teaching"} onChange={() => setKind("teaching")} />
          <span>
            教學用（含姓名）
            <br />
            <span style={{ color: A.muted }}>供教學管理，不可用於研究發表</span>
          </span>
        </label>
      </div>

      <div style={{ display: "flex", gap: "6px" }}>
        <label style={{ flex: 1 }}>
          從
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} style={{ ...field, marginTop: "4px" }} />
        </label>
        <label style={{ flex: 1 }}>
          到
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} style={{ ...field, marginTop: "4px" }} />
        </label>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
        {OUTPUTS.map((o) => (
          <label key={o.value} style={{ display: "flex", gap: "6px", alignItems: "flex-start" }}>
            <input type="radio" checked={output === o.value} onChange={() => setOutput(o.value)} />
            <span>
              {o.label}
              <br />
              <span style={{ color: A.muted }}>{o.hint}</span>
            </span>
          </label>
        ))}
      </div>

      <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
        <input type="checkbox" checked={includeContent} onChange={(e) => setIncludeContent(e.target.checked)} />
        包含作答原文與訊息內容{kind === "research" ? "（會遮罩疑似個資）" : ""}
      </label>

      <button
        onClick={handleExport}
        disabled={busy || !courseId}
        style={{ alignSelf: "flex-start", padding: "9px 22px", border: "none", backgroundColor: busy ? A.line : A.primary, color: A.onPrimary, borderRadius: "6px", fontSize: "13px", fontWeight: 700, cursor: busy ? "default" : "pointer" }}
      >
        {busy ? "匯出中…" : output === "xlsx" ? "匯出 Excel" : "匯出 CSV"}
      </button>
      <p style={{ margin: 0, fontSize: "12px", color: A.muted }}>只有教授可以匯出；每次匯出都會留下紀錄。</p>
      {msg && <p style={{ margin: 0, color: msg.ok ? A.primary : A.bad }}>{msg.text}</p>}
    </div>
  );
}
