"use client";

// 個人資料頁：研究資料使用同意（#120）
// GET／PUT /api/me/research-consent（backend/core/research_consent.py）

import { useEffect, useState } from "react";
import { ApiError, apiFetch } from "@/utils/api";
import { ResearchConsentExplain, type ResearchConsentStatus } from "@/components/ResearchConsent";
import { A, BTN_SECONDARY } from "../../theme";

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("zh-TW", { hour12: false }) : "");

export default function ResearchConsentSection({ sectionStyle, h2Style }: { sectionStyle: React.CSSProperties; h2Style: React.CSSProperties }) {
  const [status, setStatus] = useState<ResearchConsentStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<{ data: ResearchConsentStatus }>("/api/me/research-consent").then(
      (res) => active && setStatus(res.data),
      (err) => active && setLoadError(err instanceof ApiError ? err.message : "連不到後端，請稍後再試。")
    );
    return () => {
      active = false;
    };
  }, []);

  const change = async (consented: boolean) => {
    if (
      !consented &&
      !confirm("確定要撤回研究同意嗎？\n\n之後的研究匯出不會包含你的資料（包括之前的作答），使用不受影響。\n已經匯出給研究團隊的匿名資料無法收回。")
    )
      return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await apiFetch<{ data: ResearchConsentStatus; message: string }>("/api/me/research-consent", {
        method: "PUT",
        body: JSON.stringify({ consented }),
      });
      setStatus(res.data);
      setMsg({ ok: true, text: res.message });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? `儲存失敗：${err.message}` : "連不到後端，請稍後再試。" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section style={sectionStyle}>
      <h2 style={h2Style}>研究資料使用</h2>
      <ResearchConsentExplain />
      {loadError && <p style={{ margin: "10px 0 0", fontSize: "14px", color: A.bad }}>無法讀取：{loadError}</p>}
      {status && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap", marginTop: "14px" }}>
          <span style={{ fontSize: "14px", color: status.consented ? A.primary : A.ink2 }}>
            {status.consented
              ? `目前：同意（${fmt(status.consented_at)}）`
              : status.withdrawn_at
                ? `目前：已撤回同意（${fmt(status.withdrawn_at)}）`
                : "目前：不同意"}
          </span>
          <button disabled={saving} onClick={() => change(!status.consented)} style={{ ...BTN_SECONDARY, minHeight: "40px", fontWeight: 500 }}>
            {saving ? "儲存中…" : status.consented ? "撤回同意" : "改為同意"}
          </button>
        </div>
      )}
      {msg && <p style={{ margin: "10px 0 0", fontSize: "14px", color: msg.ok ? A.primary : A.bad }}>{msg.text}</p>}
    </section>
  );
}
