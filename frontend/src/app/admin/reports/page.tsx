"use client";

// 教授：問題回報處理（#91，需求說明書 PRI-003）
// 後端：/api/admin/problem-reports（backend/api/problem_reports.py，只限教授；規則在 core/problem_reports.py）
// - 篩選：狀態、類型、課程（網址 ?status= &category= &course=，儀表板的「問題回報」會帶課程過來）
// - 每筆：誰回報、哪門課、哪一頁、說明；有指出內容的附原文前 300 字與目前狀態（已遮蔽、不列入研究匯出）
// - 處理：遮蔽（不能復原）、排除／取消排除研究匯出、刪除（只限聊天訊息）；後端回傳的 actions 就是現在能做的
// - 狀態與處理結果：處理結果回報者在「我回報過的」看得到
// - 限制帳號：到帳號管理停用

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ApiError, apiFetch } from "@/utils/api";
import AdminHeader from "../courses/AdminHeader";
import { input, panel, pill, smallBtn, type Course } from "../courses/shared";
import { CATEGORIES, CATEGORY_LABEL, STATUS_LABEL, StatusTag, type ReportCategory } from "../../ReportProblem";
import { A, BODY_FONT, TITLE_FONT } from "../../theme";

type Status = "open" | "in_progress" | "resolved" | "dismissed";
type Action = "mask" | "exclude_research" | "include_research" | "delete";

type Report = {
  id: string;
  reporter_id: string;
  course_id: string | null;
  category: ReportCategory;
  description: string;
  target_type: "chat_message" | "attempt" | "form_response" | null;
  target_id: string | null;
  page: string | null;
  status: Status;
  resolution_note: string | null;
  handled_by: string | null;
  handled_at: string | null;
  created_at: string;
  target: {
    type: string;
    id: string;
    exists: boolean;
    owner_id: string | null;
    role: string | null;
    preview: string | null;
    masked: boolean;
    research_excluded: boolean;
  } | null;
  actions: Action[];
};

type Account = { id: string; email: string | null; full_name: string | null; role: string };

const TARGET_LABEL: Record<string, string> = { chat_message: "聊天訊息", attempt: "作答", form_response: "表單填答" };
const ROLE_LABEL: Record<string, string> = { owner: "教授", assistant: "助理", student: "學生", explorer: "自主探索" };

const ACTION: Record<Action, { label: string; confirm?: string; danger?: boolean }> = {
  mask: {
    label: "遮蔽內容",
    danger: true,
    confirm: "遮蔽後原文會換成「（此內容已由管理者遮蔽）」，不能復原；聊天附檔的原始檔也會一起刪除，並自動排除研究匯出。確定遮蔽？",
  },
  exclude_research: { label: "排除研究匯出" },
  include_research: { label: "取消排除" },
  delete: { label: "刪除訊息", danger: true, confirm: "刪除這則聊天訊息？刪除後學生與老師都看不到，也不能復原。" },
};

const fmt = (iso: string) => new Date(iso).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function ReportsPage() {
  return (
    <Suspense fallback={null}>
      <Reports />
    </Suspense>
  );
}

function Reports() {
  const router = useRouter();
  const sp = useSearchParams();
  const status = sp.get("status") ?? "";
  const category = sp.get("category") ?? "";
  const course = sp.get("course") ?? "";

  const [reports, setReports] = useState<Report[] | null>(null);
  const [error, setError] = useState("");
  const [courses, setCourses] = useState<Course[]>([]);
  const [people, setPeople] = useState<Record<string, Account>>({});

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(sp.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`?${next.toString()}`, { scroll: false });
  };

  const load = useCallback(() => {
    const q = new URLSearchParams();
    if (status) q.set("status", status);
    if (category) q.set("category", category);
    if (course) q.set("course_id", course);
    return apiFetch<{ data: Report[] }>(`/api/admin/problem-reports?${q}`).then(
      (res) => {
        setReports(res.data);
        setError("");
      },
      (err) => {
        setReports([]);
        if (err instanceof ApiError && err.status === 403) setError("只有教授可以處理問題回報。");
        else if (err instanceof ApiError && err.status === 503) setError("問題回報功能還沒啟用（資料庫需要執行 migration 037）。");
        else setError(err instanceof ApiError ? err.message : "讀不到問題回報，請確認後端已啟動");
      }
    );
  }, [status, category, course]);

  useEffect(() => {
    load();
  }, [load]);

  // 課程名稱、回報者姓名（帳號管理的清單，只限教授）
  useEffect(() => {
    apiFetch<{ data: Course[] }>("/api/courses").then(
      (res) => setCourses(res.data),
      () => setCourses([])
    );
    apiFetch<{ data: Account[] }>("/api/admin/accounts").then(
      (res) => setPeople(Object.fromEntries(res.data.map((a) => [a.id, a]))),
      () => setPeople({})
    );
  }, []);

  const courseTitle = (id: string | null) => (id ? courses.find((c) => c.id === id)?.title ?? "（課程）" : null);
  const replace = (r: Report) => setReports((prev) => prev?.map((x) => (x.id === r.id ? r : x)) ?? null);
  const counts = (reports ?? []).reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});

  return (
    <div style={{ minHeight: "100vh", backgroundColor: A.page, color: A.ink, fontFamily: BODY_FONT }}>
      <AdminHeader />
      <main style={{ maxWidth: "980px", margin: "0 auto", padding: "28px 20px 48px", boxSizing: "border-box" }}>
        <h1 style={{ fontFamily: TITLE_FONT, fontSize: "26px", fontWeight: 700, margin: "0 0 4px" }}>問題回報</h1>
        <p style={{ margin: "0 0 18px", fontSize: "14px", color: A.muted, lineHeight: 1.7 }}>
          學生與老師從頁首「回報問題」或聊天訊息旁「回報」送來的。處理結果寫好後，回報者在「我回報過的」看得到。
        </p>

        {/* 篩選 */}
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center", marginBottom: "16px" }}>
          <select value={status} onChange={(e) => setFilter("status", e.target.value)} aria-label="狀態" style={{ ...input, width: "auto" }}>
            <option value="">全部狀態</option>
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
          <select value={category} onChange={(e) => setFilter("category", e.target.value)} aria-label="類型" style={{ ...input, width: "auto" }}>
            <option value="">全部類型</option>
            {CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          <select value={course} onChange={(e) => setFilter("course", e.target.value)} aria-label="課程" style={{ ...input, width: "auto", maxWidth: "min(280px, 100%)" }}>
            <option value="">全部課程</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => load()} style={smallBtn}>
            重新整理
          </button>
          {reports && reports.length > 0 && (
            <span style={{ fontSize: "13px", color: A.muted }}>
              共 {reports.length} 筆
              {!status && (counts.open || counts.in_progress) ? `・待處理 ${counts.open ?? 0}・處理中 ${counts.in_progress ?? 0}` : ""}
            </span>
          )}
        </div>

        {error && (
          <p role="alert" style={{ margin: "0 0 16px", padding: "10px 14px", borderRadius: "6px", fontSize: "14px", backgroundColor: A.badSoft, borderLeft: `3px solid ${A.bad}` }}>
            {error}
          </p>
        )}
        {reports === null && <p style={{ fontSize: "14px", color: A.muted }}>載入中…</p>}
        {reports && reports.length === 0 && !error && (
          <section style={panel}>
            <p style={{ margin: 0, fontSize: "14px", color: A.muted }}>{status || category || course ? "沒有符合條件的回報。" : "還沒有人回報問題。"}</p>
          </section>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          {reports?.map((r) => (
            <ReportCard key={r.id} report={r} reporter={people[r.reporter_id]} owner={r.target?.owner_id ? people[r.target.owner_id] : undefined} courseTitle={courseTitle(r.course_id)} onChange={replace} />
          ))}
        </div>
      </main>
    </div>
  );
}

function personText(a: Account | undefined, fallback: string) {
  if (!a) return fallback;
  return `${a.full_name || a.email || "（未填姓名）"}${ROLE_LABEL[a.role] ? `（${ROLE_LABEL[a.role]}）` : ""}`;
}

function ReportCard({ report: r, reporter, owner, courseTitle, onChange }: { report: Report; reporter?: Account; owner?: Account; courseTitle: string | null; onChange: (r: Report) => void }) {
  const [status, setStatus] = useState<Status>(r.status);
  const [note, setNote] = useState(r.resolution_note ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const dirty = status !== r.status || note.trim() !== (r.resolution_note ?? "");

  const act = async (action: Action) => {
    const spec = ACTION[action];
    if (spec.confirm && !window.confirm(spec.confirm)) return;
    setBusy(action);
    setError("");
    setMessage("");
    try {
      const res = await apiFetch<{ data: Report }>(`/api/admin/problem-reports/${r.id}/actions`, { method: "POST", body: JSON.stringify({ action }) });
      onChange(res.data);
      setStatus(res.data.status);
      setMessage(action === "mask" ? "已遮蔽。" : action === "delete" ? "已刪除這則訊息。" : action === "exclude_research" ? "已排除研究匯出。" : "已取消排除。");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "處理失敗");
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    setError("");
    setMessage("");
    try {
      const res = await apiFetch<{ data: Report }>(`/api/admin/problem-reports/${r.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status, resolution_note: note }),
      });
      // PATCH 回傳的是回報本身（沒有 target、actions），沿用原本的
      onChange({ ...r, ...res.data, target: r.target, actions: r.actions });
      setMessage("已儲存。");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "儲存失敗");
    } finally {
      setBusy(null);
    }
  };

  const t = r.target;
  return (
    <article style={{ ...panel, padding: "18px 20px", borderLeft: `3px solid ${r.status === "open" ? A.warn : r.status === "in_progress" ? A.primary : A.line}` }}>
      <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
        <StatusTag status={r.status} />
        <b style={{ fontSize: "15px" }}>{CATEGORY_LABEL[r.category] ?? r.category}</b>
        <span style={{ fontSize: "12px", color: A.muted }}>{fmt(r.created_at)}</span>
      </div>
      <div style={{ fontSize: "13px", color: A.ink2, marginTop: "6px", lineHeight: 1.7 }}>
        回報者：{personText(reporter, "（帳號）")}
        {courseTitle && <>・課程：{courseTitle}</>}
        {r.page && (
          <>
            ・頁面：<code style={{ fontSize: "12px", color: A.muted }}>{r.page}</code>
          </>
        )}
      </div>
      <p style={{ margin: "10px 0 0", fontSize: "15px", lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{r.description}</p>

      {/* 被回報的內容 */}
      {t && (
        <div style={{ marginTop: "12px", padding: "12px 14px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: A.page }}>
          <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap", fontSize: "12px", color: A.muted }}>
            <span style={{ fontWeight: 700, color: A.ink2 }}>被回報的{TARGET_LABEL[t.type] ?? "內容"}</span>
            {t.exists && t.role && <span>・{t.role === "bot" ? "機器人回覆" : "學生寫的"}</span>}
            {t.exists && t.owner_id && <span>・{personText(owner, "（帳號）")}</span>}
            {t.masked && <span style={pill(A.ink2, A.card)}>已遮蔽</span>}
            {!t.masked && t.research_excluded && <span style={pill(A.ink2, A.card)}>不列入研究匯出</span>}
          </div>
          {!t.exists ? (
            <p style={{ margin: "6px 0 0", fontSize: "14px", color: A.muted }}>這筆內容已經刪除。</p>
          ) : (
            <p style={{ margin: "6px 0 0", fontSize: "14px", lineHeight: 1.7, whiteSpace: "pre-wrap", color: t.masked ? A.muted : A.ink }}>{t.preview || "（沒有文字內容）"}</p>
          )}
          {r.actions.length > 0 && (
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "10px" }}>
              {r.actions.map((a) => (
                <button key={a} type="button" disabled={busy !== null} onClick={() => act(a)} style={{ ...smallBtn, ...(ACTION[a].danger ? { color: A.bad, borderColor: A.badLine } : {}), opacity: busy && busy !== a ? 0.6 : 1 }}>
                  {busy === a ? "處理中…" : ACTION[a].label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {!t && <p style={{ margin: "8px 0 0", fontSize: "12px", color: A.muted }}>沒有指出是哪一則內容，只能更新狀態與處理結果。</p>}

      {/* 狀態與處理結果 */}
      <div className="rpt-handle">
        <label style={{ fontSize: "13px", fontWeight: 700, color: A.ink2 }}>
          狀態
          <select value={status} onChange={(e) => setStatus(e.target.value as Status)} style={{ ...input, marginTop: "4px" }}>
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: "13px", fontWeight: 700, color: A.ink2 }}>
          處理結果（回報者看得到）
          <textarea
            rows={2}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：已遮蔽你作答裡的姓名，謝謝提醒。"
            style={{ ...input, marginTop: "4px", resize: "vertical", fontFamily: "inherit", fontWeight: 400 }}
          />
        </label>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", marginTop: "10px", flexWrap: "wrap" }}>
        <span style={{ fontSize: "12px", color: A.muted }}>
          {r.handled_at ? `${STATUS_LABEL[r.status]}於 ${fmt(r.handled_at)}` : "要限制帳號，請到"}
          {!r.handled_at && (
            <Link href="/admin/accounts" style={{ color: A.primary }}>
              帳號管理
            </Link>
          )}
          {!r.handled_at && "停用"}
        </span>
        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          {message && <span role="status" style={{ fontSize: "13px", color: A.primary }}>{message}</span>}
          {error && <span role="alert" style={{ fontSize: "13px", color: A.bad }}>{error}</span>}
          <button
            type="button"
            onClick={save}
            disabled={!dirty || busy !== null}
            style={{ padding: "8px 16px", borderRadius: "6px", border: "none", backgroundColor: A.primary, color: A.onPrimary, fontSize: "13px", fontWeight: 700, cursor: dirty ? "pointer" : "default", opacity: dirty && !busy ? 1 : 0.5 }}
          >
            {busy === "save" ? "儲存中…" : "儲存"}
          </button>
        </div>
      </div>
      <style>{`
        .rpt-handle { display: grid; grid-template-columns: 160px minmax(0, 1fr); gap: 12px; margin-top: 14px; padding-top: 14px; border-top: 1px solid ${A.line}; }
        @media (max-width: 560px) { .rpt-handle { grid-template-columns: minmax(0, 1fr); } }
      `}</style>
    </article>
  );
}
