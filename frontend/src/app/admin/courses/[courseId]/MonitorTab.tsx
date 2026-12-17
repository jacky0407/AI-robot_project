"use client";

// 課程詳細頁：學習監控（學生 × 關卡作答狀況；原本的「監控總覽」頁）
// 每個指派的模組一張表：一列一位學生、一欄一個關卡；點一格看那位學生在那一關的每次作答
// 後端：GET /api/admin/overview、GET /api/admin/students/{user_id}/steps/{step_id}、/profile（backend/api/admin.py）

import { useEffect, useState } from "react";
import Link from "next/link";
import { ApiError, apiFetch } from "@/utils/api";
import ModuleTranscript from "./ModuleTranscript";
import { A, TITLE_FONT } from "../../../theme";

type CellStatus = "not_started" | "in_progress" | "passed" | "needs_review"; // 舊欄位，畫面改用 progress
// 「通過了沒」與「有沒有作答等老師」分開顯示（2026-11-12 排練回饋）
type Progress = "not_started" | "not_passed" | "passed";
type ReviewReason = "escalated" | "low_confidence" | "step_requires_review" | "awaiting_teacher_pass";

type Cell = {
  status: CellStatus;
  progress: Progress;
  score: number | null; // 和 progress 看同一次作答：已通過用通過那次的分數，否則用最近一次有分數的（老師優先於 AI）
  score_source: "teacher" | "ai" | null;
  attempt_count: number;
  evaluated_count: number;
  latest_ai_score: number | null;
  best_ai_score: number | null;
  teacher_score: number | null;
  passed: boolean;
  hints_used: number;
  needs_review_count: number; // 在「待複核」分頁裡的筆數（和分頁同一套規則）
  priority_review_count?: number; // 其中有標原因、要優先看的筆數（舊後端沒有）
  review_reasons: ReviewReason[];
  last_activity_at: string | null;
};

type Step = {
  step_id: string;
  step_order: number;
  step_title: string;
  tool_title: string;
  is_required: boolean;
  pass_score: number;
  require_teacher_review: boolean;
  summary: { started: number; passed: number; needs_review: number; avg_score: number | null; avg_latest_ai_score: number | null };
};

type StudentRow = {
  user_id: string;
  full_name: string;
  email: string;
  required_passed: number;
  required_total: number;
  needs_review_count: number;
  last_activity_at: string | null;
  cells: Record<string, Cell>;
};

type ModuleOverview = {
  module_id: string;
  title: string;
  is_published: boolean;
  needs_review_count?: number; // 這個模組在「待複核」分頁裡的筆數（舊後端沒有）
  steps: Step[];
  students: StudentRow[];
};
type Overview = { course: { id: string; title: string }; student_count: number; modules: ModuleOverview[] };

type AttemptDetail = {
  submission_id: string;
  attempt_number: number;
  submitted_at: string;
  status: string;
  tutor_action: string | null;
  content: string;
  ai_evaluation: { total_score: number | null; confidence: number | null; feedback_text: string } | null;
  teacher_review: { decision: string; final_score: number | null; is_published: boolean } | null;
  hints: { hint_level: number }[];
  awaiting_review?: boolean; // 在「待複核」分頁裡（舊後端沒有）
  review_reasons: ReviewReason[];
};
// GET /api/admin/students/{user_id}/profile（backend/core/learner_profile.py 的 build_profile）
type LearnerProfile = {
  attempt_count: number;
  evaluated_count: number;
  dimensions: { name: string; mastery: number; latest: number; trend: "up" | "down" | "flat" | "new"; evaluations: number; step_orders: (number | null)[] }[];
  errors: { code: string; label: string; count: number; step_orders: (number | null)[]; last_seen_at: string | null; active: boolean; improved_at: string | null }[];
  steps: { step_id: string; step_order: number | null; step_title: string; attempts: number; evaluated: number; best_score: number | null; latest_score: number | null; passed: boolean }[];
  teacher_notes: { step_order: number | null; final_score: number | null; feedback: string; reviewed_at: string | null }[];
};
type ProfileResponse = { student: { full_name: string; email: string }; module: { title: string }; profile: LearnerProfile; saved_version: number | null };

type StepDetail = { student: { full_name: string; email: string }; step: { step_title: string; pass_score: number }; attempts: AttemptDetail[] };

const PROGRESS_STYLE: Record<Progress, { text: string; color: string; bg: string }> = {
  not_started: { text: "未開始", color: A.muted, bg: A.page },
  // 「未通過」不是錯誤，用暖灰而不是紅色或綠色（UI_STYLE §3）
  not_passed: { text: "未通過", color: A.ink2, bg: A.card },
  passed: { text: "已通過", color: A.primary, bg: A.primarySoft },
};
const REVIEW_COLOR = A.warn;

const REASON_TEXT: Record<ReviewReason, string> = {
  escalated: "AI 建議找老師",
  low_confidence: "AI 信心不足",
  step_requires_review: "教師強制審核點",
  awaiting_teacher_pass: "等老師判定通過",
};

const DECISION_TEXT: Record<string, string> = {
  accept_ai: "採用 AI 評分",
  modify: "調整分數",
  override: "推翻 AI 判定",
  request_retry: "要求重做",
};

const ATTEMPT_STATUS_TEXT: Record<string, string> = {
  passed: "通過",
  revision_required: "需修改",
  submitted: "已送出",
  draft: "草稿",
};

// 放在分頁內容裡，每個模組用一個較淺的區塊
const panel: React.CSSProperties = { backgroundColor: A.page, borderRadius: "10px", padding: "16px", border: `1px solid ${A.page}` };
const smallBtn: React.CSSProperties = { padding: "5px 12px", fontSize: "12px", borderRadius: "6px", border: `1px solid ${A.line}`, backgroundColor: "transparent", color: A.ink2, cursor: "pointer" };
const th: React.CSSProperties = { padding: "8px 10px", fontSize: "12px", fontWeight: 700, color: A.ink2, textAlign: "left", borderBottom: `1px solid ${A.line}`, verticalAlign: "bottom" };
const td: React.CSSProperties = { padding: "6px", borderBottom: `1px solid ${A.page}`, verticalAlign: "top" };

// 2026-11-08T10:00:00+00:00 → 11/8 18:00（台灣時間）
function shortTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

function errorText(err: unknown, what: string): string {
  return err instanceof ApiError
    ? `無法讀取${what}：${err.message}`
    : "無法連線到後端（請確認 FastAPI 已啟動，且 NEXT_PUBLIC_API_URL 設定正確）";
}

export default function MonitorTab({ courseId, onGoToTab }: { courseId: string; onGoToTab: (tab: "modules") => void }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [selected, setSelected] = useState<{ student: StudentRow; step: Step } | null>(null);
  const [profileOf, setProfileOf] = useState<{ student: StudentRow; module: ModuleOverview } | null>(null);

  // 重新整理 = tick + 1；loading 由「目前要的資料」和「已載入的資料」是否一致推出來，
  // 不在 effect 裡同步 setState（react-hooks/set-state-in-effect）
  const [tick, setTick] = useState(0);
  const [loadedKey, setLoadedKey] = useState("");
  const wantedKey = `${courseId}:${tick}`;
  const loading = loadedKey !== wantedKey;

  useEffect(() => {
    let active = true;
    apiFetch<{ data: Overview }>(`/api/admin/overview?course_id=${encodeURIComponent(courseId)}`).then(
      (res) => {
        if (!active) return;
        setOverview(res.data);
        setErrorMsg("");
        setLoadedKey(`${courseId}:${tick}`);
      },
      (err) => {
        if (!active) return;
        setOverview(null);
        setErrorMsg(errorText(err, "學習狀況"));
        setLoadedKey(`${courseId}:${tick}`);
      }
    );
    return () => {
      active = false;
    };
  }, [courseId, tick]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
        <div>
          <h2 style={{ fontFamily: TITLE_FONT, fontSize: "16px", fontWeight: 700, margin: "0 0 4px" }}>學習監控</h2>
          <p style={{ fontSize: "12px", color: A.muted, margin: 0 }}>
            每個模組一張表：一列一位學生、一欄一個關卡。有作答等待複核的學生排在最上面；點一格看那位學生在那一關的每次作答，點學生姓名看學習概況。
          </p>
        </div>
        <button onClick={() => setTick((t) => t + 1)} disabled={loading} style={{ ...smallBtn, flexShrink: 0 }}>
          {loading ? "載入中…" : "重新整理"}
        </button>
      </div>

      {errorMsg && <p style={{ fontSize: "13px", color: A.bad, margin: 0 }}>{errorMsg}</p>}
      {!overview && !errorMsg && <p style={{ fontSize: "13px", color: A.muted, margin: 0 }}>載入中…（後端剛喚醒時可能要等 30 秒）</p>}

      {overview && overview.modules.length > 0 && <Legend />}

      {overview && overview.modules.length === 0 && (
        <p style={{ fontSize: "13px", color: A.muted, margin: 0 }}>
          這門課還沒有安排模組，請到
          <button onClick={() => onGoToTab("modules")} style={linkBtn}>模組管理</button>
          指派或建立。
        </p>
      )}

      {overview?.modules.map((m) => (
        <ModuleTable
          key={m.module_id}
          module={m}
          onGoToModules={() => onGoToTab("modules")}
          onSelect={(student, step) => setSelected({ student, step })}
          onSelectStudent={(student) => setProfileOf({ student, module: m })}
        />
      ))}

      {selected && <DetailDrawer courseId={courseId} student={selected.student} step={selected.step} onClose={() => setSelected(null)} />}
      {profileOf && <ProfileDrawer student={profileOf.student} module={profileOf.module} onClose={() => setProfileOf(null)} />}
    </div>
  );
}

const linkBtn: React.CSSProperties = { padding: 0, margin: "0 4px", border: "none", background: "none", color: A.primary, fontSize: "13px", cursor: "pointer", textDecoration: "underline" };

function Legend() {
  return (
    <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", fontSize: "12px", color: A.muted }}>
      {(Object.keys(PROGRESS_STYLE) as Progress[]).map((s) => (
        <span key={s} style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <span style={{ width: "12px", height: "12px", borderRadius: "3px", backgroundColor: PROGRESS_STYLE[s].bg, border: `1px solid ${PROGRESS_STYLE[s].color}` }} />
          {PROGRESS_STYLE[s].text}
        </span>
      ))}
      <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
        <span style={{ width: "12px", height: "12px", borderRadius: "3px", border: `2px solid ${REVIEW_COLOR}` }} />
        黃框＝有要優先看的作答
      </span>
      <span>・「N 筆待複核」和「待複核」分頁算法相同</span>
      <span>・分數：已通過的格子是通過那一次的分數，其他是最近一次的分數；那次有老師分數就以老師為準</span>
    </div>
  );
}

function ModuleTable({
  module,
  onGoToModules,
  onSelect,
  onSelectStudent,
}: {
  module: ModuleOverview;
  onGoToModules: () => void;
  onSelect: (s: StudentRow, step: Step) => void;
  onSelectStudent: (s: StudentRow) => void;
}) {
  return (
    <section style={panel}>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
        <h2 style={{ fontFamily: TITLE_FONT, fontSize: "15px", fontWeight: 700, margin: 0 }}>{module.title || "（未命名模組）"}</h2>
        {!module.is_published && (
          <span style={{ fontSize: "11px", padding: "2px 8px", borderRadius: "9999px", color: A.warn, backgroundColor: A.warnSoft }}>未發布：學生看不到</span>
        )}
        <span style={{ fontSize: "12px", color: A.muted }}>
          {module.students.length} 位學生・{module.steps.length} 個關卡
        </span>
        {(module.needs_review_count ?? 0) > 0 && (
          <span style={{ fontSize: "12px", color: REVIEW_COLOR, fontWeight: 700 }}>待複核 {module.needs_review_count} 筆</span>
        )}
      </div>

      {module.steps.length === 0 ? (
        <p style={{ fontSize: "13px", color: A.muted, margin: 0 }}>
          這個模組沒有啟用中的關卡，請到
          <button onClick={onGoToModules} style={linkBtn}>模組管理</button>
          新增。
        </p>
      ) : module.students.length === 0 ? (
        <p style={{ fontSize: "13px", color: A.muted, margin: 0 }}>這門課還沒有已加入的學生。</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", minWidth: "100%" }}>
            <thead>
              <tr>
                <th style={{ ...th, position: "sticky", left: 0, backgroundColor: A.card, minWidth: "160px" }}>學生</th>
                {module.steps.map((s) => (
                  <th key={s.step_id} style={{ ...th, minWidth: "120px" }}>
                    <div>
                      {s.step_order}. {s.step_title}
                    </div>
                    <div style={{ fontWeight: "normal", color: A.muted, marginTop: "2px" }}>
                      門檻 {s.pass_score}
                      {!s.is_required && "・選修"}
                      {s.require_teacher_review && "・強制審核"}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {module.students.map((st) => (
                <tr key={st.user_id}>
                  <td style={{ ...td, position: "sticky", left: 0, backgroundColor: A.card, padding: "8px 10px" }}>
                    <button
                      onClick={() => onSelectStudent(st)}
                      title="查看學生概述"
                      style={{ padding: 0, border: "none", background: "none", color: A.primary, fontSize: "13px", fontWeight: 700, cursor: "pointer", textAlign: "left" }}
                    >
                      {st.full_name || "（未填姓名）"} ›
                    </button>
                    <div style={{ fontSize: "11px", color: A.muted }}>{st.email}</div>
                    <div style={{ fontSize: "11px", color: A.muted, marginTop: "2px" }}>
                      必修 {st.required_passed}/{st.required_total}・最後 {shortTime(st.last_activity_at)}
                    </div>
                  </td>
                  {module.steps.map((s) => (
                    <td key={s.step_id} style={td}>
                      <CellButton cell={st.cells[s.step_id]} onClick={() => onSelect(st, s)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td style={{ ...td, position: "sticky", left: 0, backgroundColor: A.card, padding: "8px 10px", fontSize: "12px", color: A.muted, fontWeight: 700 }}>
                  全班
                </td>
                {module.steps.map((s) => (
                  <td key={s.step_id} style={{ ...td, fontSize: "11px", color: A.muted, padding: "8px 10px", lineHeight: 1.6 }}>
                    開始 {s.summary.started}・通過 {s.summary.passed}
                    <br />
                    {s.summary.needs_review > 0 && <span style={{ color: REVIEW_COLOR }}>待複核 {s.summary.needs_review} 人・</span>}
                    平均 {s.summary.avg_score != null ? `${s.summary.avg_score} 分` : "—"}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

function CellButton({ cell, onClick }: { cell: Cell | undefined; onClick: () => void }) {
  if (!cell) return null;
  // 舊後端沒有 progress 時，從 passed／attempt_count 推出來
  const progress: Progress = cell.progress ?? (cell.attempt_count === 0 ? "not_started" : cell.passed ? "passed" : "not_passed");
  const style = PROGRESS_STYLE[progress];
  const started = cell.attempt_count > 0;
  const waiting = cell.needs_review_count > 0;
  // 黃框只給要優先看的；舊後端沒有 priority_review_count 時，有原因就當作要優先看
  const priority = (cell.priority_review_count ?? (cell.review_reasons.length > 0 ? cell.needs_review_count : 0)) > 0;
  // 後端有給 score_source 就照用（null = 未評分），不要再退回其他作答的分數，否則「已通過」旁邊會出現沒過門檻的分數
  const hasScoreFields = cell.score_source !== undefined;
  const score = hasScoreFields ? cell.score : (cell.teacher_score ?? cell.latest_ai_score);
  const source = hasScoreFields ? cell.score_source : cell.teacher_score !== null ? "teacher" : cell.latest_ai_score !== null ? "ai" : null;
  return (
    <button
      onClick={onClick}
      disabled={!started}
      style={{
        width: "100%",
        minHeight: "52px",
        padding: "6px 8px",
        borderRadius: "8px",
        border: priority ? `2px solid ${REVIEW_COLOR}` : `1px solid ${started ? (progress === "passed" ? A.goodLine : A.faint) : A.page}`,
        backgroundColor: style.bg,
        color: A.ink,
        textAlign: "left",
        cursor: started ? "pointer" : "default",
        fontSize: "12px",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: "6px", alignItems: "baseline" }}>
        <span style={{ color: style.color, fontWeight: 700 }}>{style.text}</span>
        {started && (
          <span style={{ color: source === "teacher" ? A.primary : A.ink2, whiteSpace: "nowrap" }}>
            {source === "teacher" ? `老師 ${score}` : source === "ai" ? `AI ${score}` : "未評分"}
          </span>
        )}
      </div>
      {started && (
        <div style={{ marginTop: "2px", color: A.muted }}>
          作答 {cell.attempt_count} 次・提示 {cell.hints_used}
        </div>
      )}
      {waiting && (
        <div style={{ marginTop: "4px", color: priority ? REVIEW_COLOR : A.ink2, fontWeight: 700 }}>
          {cell.needs_review_count} 筆待複核
          {cell.review_reasons.length > 0 && (
            <span style={{ fontWeight: "normal" }}>：{cell.review_reasons.map((r) => REASON_TEXT[r] ?? r).join("、")}</span>
          )}
        </div>
      )}
    </button>
  );
}

function DetailDrawer({ courseId, student, step, onClose }: { courseId: string; student: StudentRow; step: Step; onClose: () => void }) {
  const [detail, setDetail] = useState<StepDetail | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    let active = true;
    apiFetch<{ data: StepDetail }>(
      `/api/admin/students/${encodeURIComponent(student.user_id)}/steps/${encodeURIComponent(step.step_id)}`
    ).then(
      (res) => active && setDetail(res.data),
      (err) => active && setErrorMsg(errorText(err, "作答紀錄"))
    );
    return () => {
      active = false;
    };
  }, [student.user_id, step.step_id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, backgroundColor: A.overlay, display: "flex", justifyContent: "flex-end", zIndex: 50 }}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="drawer-title"
        onClick={(e) => e.stopPropagation()}
        style={{ width: "min(560px, 100%)", height: "100%", overflowY: "auto", backgroundColor: A.page, borderLeft: `1px solid ${A.line}`, padding: "20px", boxSizing: "border-box" }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", marginBottom: "16px" }}>
          <div>
            <h2 id="drawer-title" style={{ fontSize: "16px", fontWeight: 700, margin: "0 0 4px 0" }}>
              {student.full_name || student.email}
            </h2>
            <p style={{ fontSize: "12px", color: A.muted, margin: 0 }}>
              {step.step_order}. {step.step_title}・{step.tool_title}・門檻 {step.pass_score}
            </p>
          </div>
          <button onClick={onClose} style={smallBtn} aria-label="關閉">
            ✕
          </button>
        </div>

        {errorMsg && <p style={{ fontSize: "13px", color: A.bad }}>{errorMsg}</p>}
        {!detail && !errorMsg && <p style={{ fontSize: "13px", color: A.muted }}>載入中…</p>}
        {detail?.attempts.length === 0 && <p style={{ fontSize: "13px", color: A.muted }}>還沒有作答。</p>}

        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {detail?.attempts.map((a) => (
            <div key={a.submission_id} style={{ padding: "12px", borderRadius: "10px", backgroundColor: A.page, border: `1px solid ${A.page}` }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <span style={{ fontSize: "13px", fontWeight: 700 }}>
                  第 {a.attempt_number} 次・{ATTEMPT_STATUS_TEXT[a.status] ?? a.status}
                </span>
                <span style={{ fontSize: "11px", color: A.muted }}>{shortTime(a.submitted_at)}</span>
              </div>

              <p style={{ fontSize: "12px", color: A.ink2, margin: "6px 0 0" }}>
                AI：{a.ai_evaluation?.total_score ?? (a.tutor_action === "give_hint" ? "未評分（只給提示）" : a.tutor_action === "escalate" ? "未評分（建議找老師）" : "未評分")}
                {a.ai_evaluation?.confidence != null && `・信心 ${Math.round(a.ai_evaluation.confidence * 100)}%`}
                {a.hints.length > 0 && `・提示 ${a.hints.length} 則`}
              </p>
              {a.teacher_review && (
                <p style={{ fontSize: "12px", color: A.primary, margin: "4px 0 0" }}>
                  教師：{DECISION_TEXT[a.teacher_review.decision] ?? a.teacher_review.decision}
                  {a.teacher_review.final_score !== null && ` ${a.teacher_review.final_score} 分`}
                  {!a.teacher_review.is_published && "（未發布）"}
                </p>
              )}
              {a.review_reasons.length > 0 ? (
                <p style={{ fontSize: "12px", color: A.warn, margin: "4px 0 0" }}>待複核：{a.review_reasons.map((r) => REASON_TEXT[r] ?? r).join("、")}</p>
              ) : (
                a.awaiting_review && <p style={{ fontSize: "12px", color: A.ink2, margin: "4px 0 0" }}>待複核</p>
              )}

              <p style={{ fontSize: "12px", color: A.muted, margin: "8px 0 0", whiteSpace: "pre-wrap", lineHeight: 1.6, maxHeight: "120px", overflow: "hidden" }}>
                {a.content}
              </p>

              <div style={{ marginTop: "8px" }}>
                <Link href={`/admin/review/${a.submission_id}?course=${encodeURIComponent(courseId)}`} style={{ fontSize: "12px", color: A.primary, textDecoration: "none" }}>
                  {a.teacher_review ? "查看複核 →" : "去複核 →"}
                </Link>
              </div>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}

const TREND_TEXT: Record<string, { text: string; color: string }> = {
  up: { text: "▲ 進步", color: A.primary },
  down: { text: "▼ 退步", color: A.bad },
  flat: { text: "— 持平", color: A.muted },
  new: { text: "首次", color: A.muted },
};

function ProfileDrawer({ student, module, onClose }: { student: StudentRow; module: ModuleOverview; onClose: () => void }) {
  const [data, setData] = useState<ProfileResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    let active = true;
    apiFetch<{ data: ProfileResponse }>(
      `/api/admin/students/${encodeURIComponent(student.user_id)}/profile?module_id=${encodeURIComponent(module.module_id)}`
    ).then(
      (res) => active && setData(res.data),
      (err) => active && setErrorMsg(errorText(err, "學生概述"))
    );
    return () => {
      active = false;
    };
  }, [student.user_id, module.module_id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const p = data?.profile;
  const activeErrors = p?.errors.filter((e) => e.active) ?? [];
  const improved = p?.errors.filter((e) => !e.active) ?? [];
  const section: React.CSSProperties = { marginTop: "16px" };
  const h3: React.CSSProperties = { fontSize: "13px", fontWeight: 700, margin: "0 0 8px 0", color: A.ink2 };

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, backgroundColor: A.overlay, display: "flex", justifyContent: "flex-end", zIndex: 50 }}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-title"
        onClick={(e) => e.stopPropagation()}
        style={{ width: "min(560px, 100%)", height: "100%", overflowY: "auto", backgroundColor: A.page, borderLeft: `1px solid ${A.line}`, padding: "20px", boxSizing: "border-box" }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
          <div>
            <h2 id="profile-title" style={{ fontSize: "16px", fontWeight: 700, margin: "0 0 4px 0" }}>
              {student.full_name || student.email}・學生概述
            </h2>
            <p style={{ fontSize: "12px", color: A.muted, margin: 0 }}>
              {module.title}
              {p && `・作答 ${p.attempt_count} 次（評分 ${p.evaluated_count} 次）`}
            </p>
          </div>
          <button onClick={onClose} style={smallBtn} aria-label="關閉">
            ✕
          </button>
        </div>

        <p style={{ fontSize: "11px", color: A.muted, margin: "8px 0 0" }}>
          由作答紀錄即時計算，不使用 AI；只給教師看。熟練度是各構面得分率的加權平均，越新的作答權重越高。
        </p>

        {errorMsg && <p style={{ fontSize: "13px", color: A.bad }}>{errorMsg}</p>}
        {!data && !errorMsg && <p style={{ fontSize: "13px", color: A.muted }}>載入中…</p>}
        {p && p.evaluated_count === 0 && <p style={{ fontSize: "13px", color: A.muted, marginTop: "16px" }}>還沒有被評分過的作答。</p>}

        {p && p.dimensions.length > 0 && (
          <div style={section}>
            <h3 style={h3}>各構面熟練度（弱 → 強）</h3>
            {p.dimensions.map((d) => {
              const pct = Math.round(d.mastery * 100);
              const trend = TREND_TEXT[d.trend] ?? TREND_TEXT.flat;
              return (
                <div key={d.name} style={{ marginBottom: "8px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", fontSize: "12px" }}>
                    <span>{d.name}</span>
                    <span style={{ color: A.muted, whiteSpace: "nowrap" }}>
                      {pct}%・<span style={{ color: trend.color }}>{trend.text}</span>
                    </span>
                  </div>
                  <div style={{ height: "6px", borderRadius: "3px", backgroundColor: A.page, marginTop: "4px" }}>
                    <div style={{ width: `${pct}%`, height: "100%", borderRadius: "3px", backgroundColor: pct < 60 ? A.warn : A.brand }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {p && (activeErrors.length > 0 || improved.length > 0) && (
          <div style={section}>
            <h3 style={h3}>常犯錯誤</h3>
            {activeErrors.length === 0 && <p style={{ fontSize: "12px", color: A.muted, margin: 0 }}>目前沒有仍在犯的錯誤。</p>}
            {activeErrors.map((e) => (
              <p key={e.code} style={{ fontSize: "12px", margin: "0 0 4px 0", color: A.warn }}>
                {e.label}・{e.count} 次
                <span style={{ color: A.muted }}>
                  （{e.step_orders.filter((o) => o != null).map((o) => `步驟 ${o}`).join("、")}・最後 {shortTime(e.last_seen_at)}）
                </span>
              </p>
            ))}
            {improved.length > 0 && (
              <p style={{ fontSize: "12px", margin: "8px 0 0", color: A.primary }}>
                已改善：{improved.map((e) => `${e.label}（${shortTime(e.improved_at)}）`).join("、")}
              </p>
            )}
          </div>
        )}

        {p && p.steps.length > 0 && (
          <div style={section}>
            <h3 style={h3}>各步驟</h3>
            {p.steps.map((s) => (
              <p key={s.step_id} style={{ fontSize: "12px", margin: "0 0 4px 0" }}>
                {s.step_order}. {s.step_title}：{s.passed ? <span style={{ color: A.primary }}>已通過</span> : "未通過"}
                <span style={{ color: A.muted }}>
                  ・{s.attempts} 次・最佳 {s.best_score ?? "—"}・最新 {s.latest_score ?? "—"}
                </span>
              </p>
            ))}
          </div>
        )}

        {p && p.teacher_notes.length > 0 && (
          <div style={section}>
            <h3 style={h3}>最近的教師意見（已發布）</h3>
            {p.teacher_notes.map((n, i) => (
              <p key={i} style={{ fontSize: "12px", margin: "0 0 6px 0", color: A.ink2 }}>
                步驟 {n.step_order ?? "—"}
                {n.final_score !== null && `・${n.final_score} 分`}：{n.feedback || "（無文字）"}
              </p>
            ))}
          </div>
        )}

        {data && (
          <p style={{ fontSize: "11px", color: A.muted, marginTop: "16px" }}>
            {data.saved_version ? `AI 助教目前參考的是第 ${data.saved_version} 版側寫。` : "尚未保存側寫：下一次評分後，AI 助教才會開始參考。"}
          </p>
        )}

        {/* 一個模組一個聊天室（#108）：整段對話，標出每段屬於哪個階段 */}
        <ModuleTranscript moduleId={module.module_id} userId={student.user_id} />
      </aside>
    </div>
  );
}
