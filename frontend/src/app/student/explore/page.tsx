"use client";

// 學生：自主探索模式——申請使用模組、查看申請狀態（#86：原本申請單支機器人，改成申請整個模組）
// 後端：GET /api/tool-requests/modules、GET /api/tool-requests/mine、POST /api/tool-requests（backend/api/tool_requests.py）
// 核准後可以做模組裡所有開放的關卡；以前申請的機器人照常有效到原本的到期日，顯示在申請紀錄裡

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError, apiFetch } from "@/utils/api";
import StudentHeader from "../StudentHeader";
import { isStaffRole, useRole } from "../../useRole";
import { A, BODY_FONT, BTN_PRIMARY, BTN_SECONDARY, CARD, TITLE_FONT } from "../../theme";

type Module = { id: string; title: string; description: string | null; domain: string | null; step_count: number };

type RequestStatus = "pending" | "approved" | "rejected" | "expired";
type ToolRequest = {
  id: string;
  kind: "module" | "tool" | "all"; // module = 申請模組；tool = 以前的申請機器人；all = 全部機器人
  module_id: string | null;
  tool_id: string | null;
  title: string;
  status: RequestStatus;
  daily_quota: number | null;
  start_date: string | null;
  expire_date: string | null;
  created_at: string;
};

const STATUS_LABEL: Record<RequestStatus, { text: string; color: string; bg: string }> = {
  pending: { text: "審核中", color: A.warn, bg: A.warnSoft },
  approved: { text: "已核准", color: A.primary, bg: A.primarySoft },
  rejected: { text: "未通過", color: A.bad, bg: A.badSoft },
  expired: { text: "已過期", color: A.muted, bg: A.page },
};

const card: React.CSSProperties = { ...CARD, padding: "20px 24px" };

const badge = (color: string, bg: string): React.CSSProperties => ({
  fontSize: "12px",
  padding: "2px 9px",
  borderRadius: "9999px",
  color,
  backgroundColor: bg,
  border: bg === A.page ? `1px solid ${A.line}` : "none",
  whiteSpace: "nowrap",
  flexShrink: 0,
});

const fmtDate = (d: string | null) => (d ? d.slice(0, 10) : "");

const KIND_NOTE: Record<ToolRequest["kind"], string> = { module: "", tool: "（以前申請的機器人）", all: "" };

// 這個模組目前的狀態：取最新的一筆；「全部機器人」的有效核准也算
function currentStatusFor(moduleId: string, requests: ToolRequest[]): ToolRequest | null {
  const own = requests.filter((r) => r.kind === "module" && r.module_id === moduleId);
  const activeAll = requests.find((r) => r.kind === "all" && r.status === "approved");
  const latest = own[0] ?? null; // /mine 已依 created_at 新到舊排序
  if (latest && (latest.status === "approved" || latest.status === "pending")) return latest;
  return activeAll ?? latest;
}

export default function StudentExplorePage() {
  const router = useRouter();

  const [modules, setModules] = useState<Module[] | null>(null);
  const [requests, setRequests] = useState<ToolRequest[]>([]);
  const [loadError, setLoadError] = useState("");
  const [busyModule, setBusyModule] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // 用 .then 寫：setState 都在非同步回呼裡，避免在 effect 裡同步 setState
  const load = useCallback(
    () =>
      Promise.all([
        apiFetch<{ data: Module[] }>("/api/tool-requests/modules"),
        apiFetch<{ data: ToolRequest[] }>("/api/tool-requests/mine"),
      ]).then(
        ([m, r]) => {
          setModules(m.data);
          setRequests(r.data);
          setLoadError("");
        },
        (err) => {
          setModules([]);
          setLoadError(
            err instanceof ApiError
              ? `無法讀取模組清單：${err.message}`
              : "無法連線到後端（請確認 FastAPI 已啟動，且 NEXT_PUBLIC_API_URL 設定正確）"
          );
        }
      ),
    []
  );

  useEffect(() => {
    load();
  }, [load]);

  const handleApply = async (module: Module) => {
    setBusyModule(module.id);
    setNotice(null);
    try {
      const res = await apiFetch<{ message: string }>("/api/tool-requests", {
        method: "POST",
        body: JSON.stringify({ module_id: module.id }),
      });
      setNotice({ ok: true, text: `${module.title}：${res.message}` });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: `${module.title}：${err instanceof ApiError ? err.message : "申請失敗，請稍後再試"}` });
    } finally {
      setBusyModule(null);
    }
  };

  // 教師使用學生端：不用申請，所有已發布的模組都能直接練習
  const staff = isStaffRole(useRole());
  const hasApproved = staff || requests.some((r) => r.status === "approved");

  return (
    <div style={{ minHeight: "100vh", backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT }}>
      <StudentHeader />

      <main style={{ maxWidth: "880px", margin: "32px auto", padding: "0 20px", display: "flex", flexDirection: "column", gap: "16px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "16px", flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 360px" }}>
            <h1 style={{ fontFamily: TITLE_FONT, fontSize: "26px", fontWeight: 700, margin: "0 0 6px 0" }}>自主探索</h1>
            <p style={{ fontSize: "14px", color: A.muted, margin: 0, lineHeight: 1.7 }}>
              申請想練習的模組，老師核准後可以在期限內練習模組裡的所有關卡，每天有次數上限（聊天室每則訊息算一次）。這裡的 AI 回饋僅供自我練習參考，不是正式評分。
            </p>
          </div>
          <button
            disabled={!hasApproved}
            onClick={() => router.push("/student/modules")}
            title={hasApproved ? "" : "有核准的模組後才能開始練習"}
            style={{ ...BTN_PRIMARY, minHeight: "44px", padding: "0 22px", cursor: hasApproved ? "pointer" : "not-allowed", opacity: hasApproved ? 1 : 0.45 }}
          >
            開始練習 →
          </button>
        </div>

        {notice && (
          <div
            role="status"
            style={{ padding: "10px 14px", borderRadius: "6px", fontSize: "14px", color: A.ink, backgroundColor: notice.ok ? A.primarySoft : A.badSoft, borderLeft: `3px solid ${notice.ok ? A.primary : A.bad}` }}
          >
            {notice.text}
          </div>
        )}

        {/* 可申請的模組：一行一個，行間一條線 */}
        <section style={card}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
            <h2 style={{ fontFamily: TITLE_FONT, fontSize: "17px", fontWeight: 700, margin: 0 }}>可申請的模組</h2>
            <button onClick={load} style={{ ...BTN_SECONDARY, padding: "6px 12px", fontSize: "13px", fontWeight: 500 }}>
              重新整理
            </button>
          </div>

          {loadError && <p role="alert" style={{ margin: "12px 0 0", fontSize: "14px", color: A.bad }}>{loadError}</p>}
          {modules === null && <p style={{ margin: "12px 0 0", fontSize: "14px", color: A.muted }}>載入中…</p>}
          {modules?.length === 0 && !loadError && <p style={{ margin: "12px 0 0", fontSize: "14px", color: A.muted }}>目前沒有開放申請的模組。</p>}

          <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
            {modules?.map((module, i) => {
              const current = currentStatusFor(module.id, requests);
              const label = current ? STATUS_LABEL[current.status] : null;
              const canApply = !current || current.status === "rejected" || current.status === "expired";
              return (
                <li
                  key={module.id}
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "16px", padding: "16px 0", borderTop: i === 0 ? "none" : `1px solid ${A.line}`, flexWrap: "wrap" }}
                >
                  <div style={{ minWidth: 0, flex: "1 1 260px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <span style={{ fontWeight: 700, fontSize: "15px" }}>{module.title}</span>
                      {label && (
                        <span style={badge(label.color, label.bg)}>
                          {label.text}
                          {current?.kind === "all" ? "（全部機器人）" : ""}
                        </span>
                      )}
                    </div>
                    <div style={{ marginTop: "2px", fontSize: "12px", color: A.muted }}>
                      {[module.domain, `${module.step_count} 關`].filter(Boolean).join("・")}
                    </div>
                    {module.description && <p style={{ margin: "6px 0 0", fontSize: "14px", color: A.ink2, lineHeight: 1.7 }}>{module.description}</p>}
                    {current?.status === "approved" && (
                      <p style={{ margin: "6px 0 0", fontSize: "13px", color: A.primary, fontWeight: 500 }}>
                        每天 {current.daily_quota ?? 10} 次・{current.expire_date ? `可使用到 ${fmtDate(current.expire_date)}` : "不限期"}
                      </p>
                    )}
                  </div>
                  {canApply ? (
                    <button
                      disabled={busyModule === module.id}
                      onClick={() => handleApply(module)}
                      style={{ ...BTN_PRIMARY, flexShrink: 0, fontSize: "13px", opacity: busyModule === module.id ? 0.5 : 1 }}
                    >
                      {busyModule === module.id ? "送出中…" : current ? "重新申請" : "申請使用"}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>

        {/* 申請紀錄 */}
        {requests.length > 0 && (
          <section style={card}>
            <h2 style={{ fontFamily: TITLE_FONT, fontSize: "17px", fontWeight: 700, margin: 0 }}>我的申請紀錄</h2>
            <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
              {requests.map((r, i) => {
                const label = STATUS_LABEL[r.status];
                return (
                  <li
                    key={r.id}
                    style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", padding: "12px 0", borderTop: i === 0 ? "none" : `1px solid ${A.line}` }}
                  >
                    <span style={{ minWidth: 0, fontSize: "14px" }}>
                      {r.title}
                      {KIND_NOTE[r.kind] && <span style={{ fontSize: "12px", color: A.muted }}>{KIND_NOTE[r.kind]}</span>}
                      <span style={{ display: "block", fontSize: "12px", color: A.muted, marginTop: "2px" }}>申請於 {fmtDate(r.created_at)}</span>
                    </span>
                    <span style={badge(label.color, label.bg)}>{label.text}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
